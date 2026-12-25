"""Adapt the approved S06 lecture and matching question source to S05's online layout."""
import argparse
import json
from html import escape
from pathlib import Path
from lxml import html
if __package__:
    from .export_module import PRIVATE, json_file, validate
    from .validate_lecture import LectureValidationError, validate_lecture
else:
    from export_module import PRIVATE, json_file, validate
    from validate_lecture import LectureValidationError, validate_lecture


def prefix_example_index(en, index):
    # lxml stores text before the first child in en.text, not in the child list.
    # Move that text after the index so the label always precedes the entire sentence.
    index.tag = 'small'
    index.tail = ' ' + (en.text or '')
    en.text = None
    en.insert(0, index)


def inner_html(element):
    return escape(element.text or '', quote=False) + ''.join(
        html.tostring(child, encoding='unicode') for child in element
    )


def lecture(node, source, context=None):
    context = context or f"S06 / {node.get('id', '讲解')}"
    article = node.xpath('./article')[0]
    # Use the existing site's example columns, preserving the inline verb annotations.
    for skip in article.xpath('./button | ./div[@class="legend"]'):
        article.remove(skip)
    raw = inner_html(article)
    expected = html.fragment_fromstring(source, create_parent='article')
    if article.text_content().strip() != expected.text_content().strip():
        raise LectureValidationError(f'{context}：互动页全文与统一源稿不一致')
    assert not article.xpath('.//a|.//script|.//iframe|.//button|.//img|.//input')
    assert not any(x in raw for x in ('https://', 'file://', 'data:'))
    for rank, card in enumerate(article.xpath('.//div[@class="example"]'), 1):
        indices = card.xpath('./span[@class="index"]')
        pairs = card.xpath('./div[@class="pair"]')
        label = ' / '.join(idx.text_content().strip() or '空编号' for idx in indices)
        example = f'{context} · 例 {label or card.get("id") or f"第 {rank} 张例句卡"}'
        if len(indices) != 1 or not label or not indices[0].text_content().strip():
            raise LectureValidationError(f'{example}：原稿例句卡须有且只有一个非空编号')
        if len(pairs) != 1 or len(pairs[0]) != 2:
            raise LectureValidationError(f'{example}：原稿例句卡须同时含英文和中文')
        idx, pair = indices[0], pairs[0]
        en, zh = pair
        original_en, original_zh = inner_html(en), inner_html(zh)
        original_index = inner_html(idx)
        en.tag = zh.tag = 'p'
        prefix_example_index(en, idx)
        card.insert(0, en)
        card.insert(1, zh)
        card.remove(pair)
        rendered_index = html.tostring(idx, encoding='unicode', with_tail=False)
        if (inner_html(en) != rendered_index + ' ' + original_en or inner_html(zh) != original_zh
                or inner_html(idx) != original_index):
            raise LectureValidationError(f'{example}：转换改变了编号、英文、中文、空格或标色')
    heading = node.xpath('./div[@class="section-head"]/p')[0].text_content()
    focus = node.xpath('./div[@class="formula"]/b')[0].text_content()
    intro = f'<p class="lead">{escape(heading)}</p><p class="formula">观察重点　<strong>{escape(focus)}</strong></p>'
    if node.get('id') == 's0':
        intro += '<p class="legend"><strong class="orange">谓语动词</strong><strong class="red">非谓语动词及短语</strong><strong class="dual">占位的 it</strong></p>'
    content = '<div class="s05-notes">' + intro + inner_html(article) + '</div>'
    validate_lecture(content, context)
    return content, heading


def build(source, page):
    master = json.loads(source.read_text(encoding='utf-8'))
    assert master['module_id'] == 'S06'
    doc = html.parse(page, html.HTMLParser(encoding='utf-8'))
    course = json.loads(doc.xpath('//script[@id="courseData"]')[0].text)
    units = doc.xpath('//section[@class="lessonUnit"]')
    assert len(units) == 18 and course['course'] == 'S06'
    master['version'] = master['version'].removesuffix('-审阅')
    for node, group, offline in zip(units, master['groups'], course['groups'], strict=True):
        assert node.get('id') == offline['id'] and group['id'] == offline['code']
        group['lecture'], group['goal'] = lecture(node, group['lecture'], f"S06 / {group['id']}")
        group['title'] = offline['no'] + '　' + offline['lesson']
        for q, item in zip(group['questions'], offline['items'], strict=True):
            assert q['id'] == 'S06-' + item['id'] and q['prompt'] == item['q']
            assert q.get('options') == item.get('options') and q.get('correct', q.get('answer')) == item['answer']
            assert q.get('variants') == item.get('also') and q['explanation'] == item['why']
            q['display_id'] = item['id']
    validate(master)
    return master


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--html', type=Path, required=True)
    args = parser.parse_args()
    PRIVATE.mkdir(exist_ok=True)
    try:
        bank = build(args.source, args.html)
    except LectureValidationError as error:
        parser.exit(1, f'{error}\n')
    json_file(PRIVATE / 'S06-统一内容.json', bank)
