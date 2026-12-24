"""Build S05 from reviewed student notes, the five classroom banks and paper bank."""
import argparse
import json
import subprocess
import sys
from pathlib import Path

from lxml import html
from export_module import PRIVATE, ROOT, json_file


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def question(item, prefix):
    q = dict(id='S05-' + prefix + item['id'], display_id=item['id'], prompt=item['q'],
             source=item['source'], explanation=item['why'])
    if 'options' in item:
        return dict(q, type='choice', correct=item['answer'], options=item['options'], english='')
    return dict(q, type='write', words=[item['hint']], answer=item['answer'],
                variants=item.get('also', []), sentence_mode='syntax-blocks')


def lecture(node):
    for prompt in node.xpath('./p[@class="practice"]'):
        node.remove(prompt)
    body = ''.join(html.tostring(el, encoding='unicode') for el in node if el.tag != 'h3')
    assert not node.xpath('.//script|.//a|.//img|.//iframe|.//button|.//input')
    assert 'https://' not in body and 'file://' not in body
    return '<div class="s05-notes">' + body + '</div>'


def build(notes, banks, paper):
    parts, groups, pages = [], [], {}
    reviews = load(paper)['groups']
    assert len(banks) == 5 and len(reviews) == 6
    for i, path in enumerate(banks):
        src, review = load(path), reviews[i]
        num = f'{i+1:02d}'
        section = 'S05-' + num
        assert src['section'] == section and review['id'] == 'B'+num
        document = html.parse(next(notes.glob(section+'_*.html')), html.HTMLParser(encoding='utf-8'))
        nodes = document.xpath('//article[@class="lesson"]')
        assert [n.get('id') for n in nodes] == [g['id'] for g in src['groups']]
        goal = src.get('intro', '从时态出发，拆开谓语，找出帮助表示时态、提问或否定的词。')
        parts.append(dict(id=section, title=num+'　'+src['title'], goal=goal))
        assert sum(len(g['items']) for g in src['groups']) == 40
        for group, node in zip(src['groups'][:-1], nodes[:-1]):
            code = group['code']
            assert code in node.xpath('./p[@class="practice"]')[0].text_content()
            groups.append(dict(id=num+'-'+code, label=num+' · 课堂精练 '+code,
                               title=node.find('h3').text_content(), part=i, goal=goal, kind='lesson',
                               lecture=lecture(node), questions=[question(q,num+'-') for q in group['items']]))
        pages[review['id']] = [3+2*i, 4+2*i]
        groups.append(dict(id=review['id'], label='板块回练 '+review['id'], title=nodes[-1].find('h3').text_content(),
                           part=i, goal=goal, kind='board', lecture=lecture(nodes[-1]),
                           questions=[question(q,'') for q in review['items']]))
    final = reviews[-1]
    assert final['id'] == 'R01'
    pages['R01'] = [13,18]
    goal = '把五个板块放在一起，先判断时态和句意，再决定助动词的形式和位置。'
    parts.append(dict(id='S05-R01', title='全讲综合回练', goal=goal))
    groups.append(dict(id='R01', title='五个板块混合练习', label='全讲综合回练 R01',
                       kind='final', part=5, goal=goal,
                       lecture='<p>先找主语和谓语。想一想，哪些词表示时态，哪些词表示说话人的态度？提问时谁移到前面？否定时 not 放在哪里？改成被动句时，原来的时态怎样保留？</p>',
                       questions=[question(q,'') for q in final['items']]))
    assert len(groups) == 92 and len({q['id'] for g in groups for q in g['questions']}) == 296
    return dict(module_id='S05', title='S05 助动词、情态动词、疑问句、否定句和被动语态',
                version='2026-12-24-v1', format='syntax-blocks',
                introduction='从助动词和情态动词开始，练习提问和否定，再把被动语态与上一讲的时态连起来。每个板块有 40 道课堂精练和 12 道回练，最后有 36 道综合回练。',
                parts=parts, groups=groups, pdf={'groups':pages})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--banks', nargs=5, type=Path, required=True)
    parser.add_argument('--notes', type=Path, required=True)
    parser.add_argument('--paper', type=Path, required=True)
    parser.add_argument('--pdf', type=Path, required=True)
    args = parser.parse_args()
    PRIVATE.mkdir(exist_ok=True)
    master = PRIVATE/'S05-统一内容.json'
    json_file(master, build(args.notes, args.banks, args.paper))
    subprocess.run([sys.executable, ROOT/'scripts/export_module.py', '--module','S05','--source',master,
                    '--board-pdf',args.pdf/'S05_板块回练.pdf','--review-pdf',args.pdf/'S05_完整回练.pdf'], check=True)
