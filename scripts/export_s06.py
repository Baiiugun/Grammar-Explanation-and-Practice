"""Adapt the approved S06 lecture and matching question source to S05's online layout."""
import argparse
import json
from html import escape
from pathlib import Path
from lxml import html
from export_module import PRIVATE, json_file, validate


def lecture(node, source):
    article = node.xpath('./article')[0]
    # Use the existing site's example columns, preserving the inline verb annotations.
    for skip in article.xpath('./button | ./div[@class="legend"]'):
        article.remove(skip)
    raw = ''.join(html.tostring(c, encoding='unicode') for c in article)
    expected = html.fragment_fromstring(source, create_parent='article')
    assert article.text_content().strip() == expected.text_content().strip()
    assert not article.xpath('.//a|.//script|.//iframe|.//button|.//img|.//input')
    assert not any(x in raw for x in ('https://', 'file://', 'data:'))
    for card in article.xpath('.//div[@class="example"]'):
        idx = card.xpath('./span[@class="index"]')[0]
        pair = card.xpath('./div[@class="pair"]')[0]
        en, zh = pair
        en.tag = zh.tag = 'p'
        idx.tag = 'small'
        idx.tail = ' '
        en.insert(0, idx)
        card.insert(0, en)
        card.insert(1, zh)
        card.remove(pair)
    heading = node.xpath('./div[@class="section-head"]/p')[0].text_content()
    focus = node.xpath('./div[@class="formula"]/b')[0].text_content()
    intro = f'<p class="lead">{escape(heading)}</p><p class="formula">观察重点　<strong>{escape(focus)}</strong></p>'
    if node.get('id') == 's0':
        intro += '<p class="legend"><strong class="orange">谓语动词</strong><strong class="red">非谓语动词及短语</strong><strong class="dual">占位的 it</strong></p>'
    body = ''.join(html.tostring(c, encoding='unicode') for c in article)
    return '<div class="s05-notes">' + intro + body + '</div>', heading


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
        group['lecture'], group['goal'] = lecture(node, group['lecture'])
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
    json_file(PRIVATE / 'S06-统一内容.json', build(args.source, args.html))
