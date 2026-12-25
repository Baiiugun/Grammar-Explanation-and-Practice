"""Check S06's example numbering and the lecture-only artifact."""
import hashlib
import json
from pathlib import Path
import sys
import unittest

from lxml import html

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from export_s06 import lecture  # noqa: E402
from validate_lecture import LectureValidationError, validate_lecture  # noqa: E402


class S06LectureTest(unittest.TestCase):
    def test_export_preserves_mixed_inline_text_and_spacing(self):
        cases = [
            ('For us, <b class="red">to learn English</b> <b class="orange">is</b> very easy.', 'For us, to learn English is very easy.'),
            ('<b class="dual">It</b> <b class="orange">is</b> easy for us to learn English.', 'It is easy for us to learn English.'),
            ("That's unmarked, too.", "That's unmarked, too."),
        ]
        for markup, text in cases:
            with self.subTest(text=text):
                source = ('前置说明 &amp; 提示<div class="example"><span class="index">08</span>'
                          '<div class="pair"><div class="en">' + markup + '</div>'
                          '<div class="zh">这里有<em>中文</em>。</div></div>'
                          '<p class="reason">按原句讲解。</p></div>后续说明')
                lesson = html.fromstring(
                    '<section><div class="section-head"><p>本节目标</p></div>'
                    '<div class="formula"><b>重点</b></div><article>' + source + '</article></section>'
                )
                content, _ = lecture(lesson, source)
                exported = html.fromstring(content)
                en = exported.xpath('.//p[@class="en"]')[0]
                idx = en[0]
                self.assertIsNone(en.text)
                self.assertEqual((idx.tag, idx.get('class'), idx.text), ('small', 'index', '08'))
                self.assertEqual(en.text_content(), '08 ' + text)
                self.assertIn('</small> ' + markup + '</p>', content)
                self.assertIn('前置说明 &amp; 提示', content)
                self.assertIn('后续说明', content)
                self.assertEqual(exported.xpath('.//p[@class="zh"]')[0].text_content(), '这里有中文。')

    def current_s06_lectures(self):
        docs = ROOT / 'docs'
        catalog = json.loads((docs / 'data/catalog.json').read_text(encoding='utf-8'))
        module = next(item for item in catalog['modules'] if item['id'] == 'S06')
        version = module['versions'][module['release']]
        release = json.loads((docs / version['path']).read_text(encoding='utf-8'))
        lectures = {group['id']: group.get('lecture', '') for group in release['groups']}
        if 'lecture' in version:
            revision_bytes = (docs / version['lecture']['path']).read_bytes()
            revision = json.loads(revision_bytes)
            self.assertEqual(hashlib.sha256(revision_bytes).hexdigest(), version['lecture']['digest'])
            self.assertEqual(revision['release'], release['release'])
            self.assertEqual(revision['lectures'].keys(), lectures.keys())
            lectures = revision['lectures']
        return lectures

    def test_numbering_of_current_s06_lecture(self):
        total = sum(validate_lecture(markup, f'S06 / {group}') for group, markup in self.current_s06_lectures().items())
        self.assertGreater(total, 0)

    def test_formal_object_marking_covers_only_the_placeholder_and_whole_that_clause(self):
        lecture = html.fromstring(self.current_s06_lectures()['C08'])
        self.assertIn('真正的宾语', [node.text_content() for node in lecture.xpath('.//th')])
        self.assertIn('蓝色下划线', lecture.text_content())
        complements = lecture.xpath('.//table/tbody/tr/td[3]')
        self.assertEqual([cell.text_content() for cell in complements], ['possible', 'interesting'])
        self.assertTrue(all('white-space:nowrap' in cell.attrib.get('style', '') for cell in complements))
        for number, qualifier in [('22', ' in the local shops'), ('26', '')]:
            with self.subTest(example=number):
                card = lecture.get_element_by_id(f'eg-{number}')
                en = card.xpath('./p[@class="en"]')[0]
                placeholder, clause = en.xpath('./span[@class="object-link"]')
                clause_text = f'that so many products{qualifier} were made in China'
                self.assertEqual(en.text_content(), f'{number} He found it interesting {clause_text}.')
                self.assertEqual(placeholder.get('data-object-role'), 'placeholder')
                self.assertEqual(clause.get('data-object-role'), 'clause')
                self.assertEqual((placeholder.text_content(), placeholder.tail), ('it', ' interesting '))
                self.assertEqual((clause.text_content(), clause.tail), (clause_text, '.'))
                self.assertEqual(placeholder.attrib['style'], clause.attrib['style'])
                self.assertIn('text-decoration:underline', placeholder.attrib['style'])
                self.assertIn('text-decoration-color:', placeholder.attrib['style'])
                self.assertEqual([verb.text_content() for verb in en.xpath('.//b[@class="orange"]')], ['found', 'were made'])
                self.assertEqual(clause.xpath('./b[@class="orange"]')[0].text_content(), 'were made')
                self.assertFalse(en.xpath('.//b[@class="dual" or @class="red"]'))
                reason = card.xpath('./p[@class="reason"]')[0].text_content()
                for wording in ('他觉得什么有趣？', 'it', '形式宾语', '从 that 到 China', '真正的宾语',
                                'interesting', '宾补', 'found', '主句', 'were made', '从句', '谓语'):
                    self.assertIn(wording, reason)

    def test_source_conversion_rejects_missing_number_and_changed_english(self):
        for markup, message in [
            ('<div class="pair"><div class="en">A text.</div><div class="zh">例句。</div></div>', '非空编号'),
            ('<span class="index">08</span><div class="pair"><div class="en">A text.</div><div class="zh">例句。</div></div>', '互动页全文与统一源稿不一致'),
        ]:
            with self.subTest(message=message):
                source = f'<div class="example">{markup}</div>'
                lesson = html.fromstring(
                    '<section><div class="section-head"><p>本节目标</p></div>'
                    '<div class="formula"><b>重点</b></div><article>' + source + '</article></section>'
                )
                expected = source.replace('A text.', 'Other text.') if '全文' in message else source
                with self.assertRaisesRegex(LectureValidationError, 'S06 / C04.*' + message):
                    lecture(lesson, expected, 'S06 / C04')


if __name__ == '__main__':
    unittest.main()
