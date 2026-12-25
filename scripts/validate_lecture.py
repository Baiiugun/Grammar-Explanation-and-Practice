"""Validate the numbered example markup used in exported course lectures."""

from argparse import ArgumentParser
from dataclasses import dataclass, field
from html.parser import HTMLParser
import json
from pathlib import Path


VOID_TAGS = set('area base br col embed hr img input link meta param source track wbr'.split())


class LectureValidationError(ValueError):
    """A numbered example is missing or misplaced."""


@dataclass(eq=False)
class Element:
    tag: str
    attrs: dict[str, str] = field(default_factory=dict)
    children: list = field(default_factory=list)

    def has_class(self, name):
        return name in (self.attrs.get('class') or '').split()

    def elements(self):
        for child in self.children:
            if isinstance(child, Element):
                yield child
                yield from child.elements()

    def text(self):
        return ''.join(child.text() if isinstance(child, Element) else child for child in self.children)


class LectureParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.root = Element('root')
        self.stack = [self.root]

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(Element(tag, dict(attrs)))

    def handle_starttag(self, tag, attrs):
        self.handle_startendtag(tag, attrs)
        if tag not in VOID_TAGS:
            self.stack.append(self.stack[-1].children[-1])

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def significant(children):
    return [child for child in children if isinstance(child, Element) or child.strip()]


def marker_children(element, name):
    return [child for child in element.elements() if child.has_class(name)]


def validate_lecture(markup, context):
    parser = LectureParser()
    parser.feed(markup)
    parser.close()
    elements = list(parser.root.elements())
    cards = [el for el in elements if el.has_class('example')]
    owned_markers = set()
    labels = set()

    def bad(label, description):
        raise LectureValidationError(f'{context} · 例 {label}：{description}')

    for rank, card in enumerate(cards, 1):
        markers = marker_children(card, 'index')
        english = [child for child in card.children if isinstance(child, Element) and child.has_class('en')]
        owned_markers.update(markers)
        label = ' / '.join(marker.text().strip() or '空编号' for marker in markers) or card.attrs.get('id') or f'第 {rank} 张例句卡'
        if len(markers) != 1:
            bad(label, '例句卡须有且只有一个编号，后续英文变体共用首行编号')
        if not english:
            bad(label, '找不到例句卡的英文行')
        marker = markers[0]
        normalized = ''.join(marker.text().split())
        if not normalized:
            bad(label, '编号不能为空')
        first_line = significant(english[0].children)
        if not first_line or first_line[0] is not marker:
            bad(label, '编号必须显示在首行英文句子的开头')
        following = english[0].children[english[0].children.index(marker) + 1:]
        if not following or not isinstance(following[0], str) or not following[0][:1].isspace():
            bad(label, '编号和英文之间需要空格')
        if not any((child.text() if isinstance(child, Element) else child).strip() for child in first_line[1:]):
            bad(label, '编号后缺少英文句子')
        if normalized in labels:
            bad(label, '本节内编号重复')
        labels.add(normalized)

    for element in elements:
        if element.has_class('en'):
            for marker in marker_children(element, 'index'):
                if marker not in owned_markers:
                    bad(marker.text().strip() or '空编号', '编号缺少对应的例句卡')
        # S02 uses idx badges for table rows and paragraph references. A note
        # may legitimately begin with multiple badges referring to different rows.
        if element.tag in {'td', 'p', 'li'}:
            badges = marker_children(element, 'idx')
            if not badges:
                continue
            front = significant(element.children)[:len(badges)]
            seen = set()
            for index, badge in enumerate(badges):
                number = ''.join(badge.text().split())
                if not number:
                    bad('空编号', '表格或讲解引用的编号不能为空')
                if index >= len(front) or front[index] is not badge:
                    bad(number, '表格或讲解引用的编号必须在本行开头')
                if number in seen:
                    bad(number, '本行编号重复')
                seen.add(number)
    return len(cards)


def validate_supplement(value, context):
    if isinstance(value, str):
        return validate_lecture(value, context)
    if isinstance(value, dict):
        return sum(validate_supplement(item, f'{context} / {key}') for key, item in value.items())
    if isinstance(value, list):
        return sum(validate_supplement(item, f'{context} / {index}') for index, item in enumerate(value, 1))
    return 0


def check_catalog(path):
    catalog = json.loads(path.read_text(encoding='utf-8'))
    docs = path.parent.parent
    modules = groups = examples = 0
    for course in catalog['modules']:
        if not course.get('published'):
            continue
        module = course['id']
        release = course['release']
        entry = course['versions'][release]
        bank = json.loads((docs / entry['path']).read_text(encoding='utf-8'))
        lectures = {group['id']: group.get('lecture', '') for group in bank['groups']}
        supplement = None
        if entry.get('lecture'):
            revision = json.loads((docs / entry['lecture']['path']).read_text(encoding='utf-8'))
            if revision['module_id'] != module or revision['release'] != release or revision['lectures'].keys() != lectures.keys():
                raise LectureValidationError(f'{module} · 讲解修订的课程、版本或题组与题库不符')
            lectures = revision['lectures']
            supplement = revision.get('supplement')
        elif entry.get('supplement'):
            supplement = json.loads((docs / entry['supplement']['path']).read_text(encoding='utf-8'))
        for group, content in lectures.items():
            examples += validate_lecture(content, f'{module} / {group}')
        examples += validate_supplement(supplement, f'{module} / 讲解补充')
        groups += len(lectures)
        modules += 1
    return modules, groups, examples


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--catalog', required=True, type=Path)
    args = parser.parse_args()
    try:
        modules, groups, examples = check_catalog(args.catalog)
    except LectureValidationError as error:
        parser.exit(1, f'{error}\n')
    print(f'已检查 {modules} 门有效课程、{groups} 组讲解及补充、{examples} 张编号例句卡')
