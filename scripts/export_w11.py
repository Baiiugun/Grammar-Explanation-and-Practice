#!/usr/bin/env python3
"""Convert the approved W11 offline HTML into the shared grammar platform.

The original HTML remains the course source. The master and seed contain
answers and stay in the ignored local deployment directory.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

from export_module import PRIVATE, ROOT, canonical, json_file


MIXED = [('ALL', '全部词形', 'ABCDEFG'), ('AB', '名词复数 + 动词三单', 'AB'),
         ('DE', '过去式 + 过去分词', 'DE')]


def form_text(value):
    return ' / '.join(value) if isinstance(value, list) else value


def lesson_sections(html):
    start = html.index('<section class="panel lesson-panel"')
    end = html.index('<section class="panel practice-panel"', start)
    sections = html[start:end]
    matches = list(re.finditer(r'<section class="panel lesson-panel" id="lesson-([A-G]|overview)"(?: hidden)?>', sections))
    assert len(matches) == 8
    output = {}
    for i, match in enumerate(matches):
        stop = matches[i+1].start() if i+1 < len(matches) else len(sections)
        body = sections[match.end():stop].strip()
        assert body.endswith('</section>')
        output[match[1]] = body[:-len('</section>')]
    return output


def scoped_style(css):
    """Scope the original simple CSS to the lesson/practice container."""
    css = re.sub(r'/\*.*?\*/', '', css, flags=re.S)
    result = []
    while css.strip():
        css = css.strip()
        start = css.index('{')
        selector = css[:start].strip()
        depth, end = 1, start+1
        while depth:
            if css[end] == '{':
                depth += 1
            elif css[end] == '}':
                depth -= 1
            end += 1
        content, css = css[start+1:end-1], css[end:]
        if selector.startswith('@media'):
            result.append(f'{selector}{{{scoped_style(content)}}}')
        elif selector.startswith('@keyframes'):
            result.append(f'{selector}{{{content}}}')
        else:
            selectors = []
            for item in selector.split(','):
                item = item.strip()
                if item in (':root', 'body'):
                    selectors.append('.word-forms-content')
                elif item != 'html':
                    selectors.append('.word-forms-content '+item)
            if selectors:
                result.append(','.join(selectors)+'{'+content+'}')
    return '\n'.join(result)


def questions(row):
    original_id = row['id']
    correct, wrong = form_text(row['answer']), form_text(row['wrong'])
    assert correct != wrong
    # Generate a stable canonical option order from the private source. The
    # student page also randomizes display order while submitting canonical indices.
    correct_index = hashlib.sha256(canonical(row).encode()).digest()[0] % 2
    options = [wrong, wrong]
    options[correct_index] = correct
    mode = ('ordered-pair' if isinstance(row['answer'], list) else
            'unordered-pair' if row['answer']=='was / were' else 'single')
    prompt = row['word']+' · '+row['target']+('（'+row['hint']+'）' if row['hint'] else '')
    common = dict(display_id=original_id, prompt=prompt, word=row['word'], form=row['target'],
                  hint=row['hint'], explanation=row['reason'], source='W11-01 词形变化 · '+original_id)
    choice = dict(common, id=f'W11-{original_id}-C', type='choice', options=options, correct=correct_index)
    write = dict(common, id=f'W11-{original_id}-W', type='write', words=[row['word']],
                 word_form_mode=mode, answer=correct, variants=row['alternate'])
    return choice, write


def convert(source):
    html = source.read_text(encoding='utf-8')
    bank = json.loads(re.search(r'<script type="application/json" id="bank-data">(.*?)</script>',html,re.S)[1])
    names, rows = bank['names'], bank['groups']
    flat = [row for category in rows.values() for row in category]
    assert len({row['id'] for row in flat}) == len(flat) == bank['total']
    by_id = {row['id']: questions(row) for row in flat}
    parts = [{'title': f'{cat} · {name}'} for cat,name in names.items()] + [{'title':'跨类别综合'}]
    groups = []

    def make_group(group_id, label, title, kind, part, category, members, **extra):
        assert members
        pairs = [by_id[row['id']] for row in members]
        return dict(id=group_id, label=label, title=title, kind=kind, part=part, category=category,
                    goal='根据指定语法要求选择或写出正确词形。',
                    questions=[p[0] for p in pairs]+[p[1] for p in pairs], **extra)

    for i,(cat,name) in enumerate(names.items()):
        for j,rule in enumerate(bank['meta'][cat],1):
            members = [row for row in rows[cat] if row['block']==rule['id']]
            groups.append(make_group(cat+'-'+rule['id'],f'专项 {cat}{j:02}',rule['title'],'lesson',i,cat,members,
                                     rule=rule['id'],short=rule['short']))
        groups.append(make_group(cat,'综合 '+cat,name,'board',i,cat,rows[cat]))
    for gid,title,cats in MIXED:
        groups.append(make_group(gid,'综合 '+gid,title,'final' if gid=='ALL' else 'board',len(names),cats[0],
                                 [row for cat in cats for row in rows[cat]]))
    style = re.search(r'<style>(.*?)</style>',html,re.S)[1]
    return dict(title='W11 词形变化（时态预备）',version='2026-12-18-v1-词形变化', format='word-forms',parts=parts,
                groups=groups,wordForms=dict(names=names,total=len(flat),sections=lesson_sections(html),style=scoped_style(style)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source',required=True,type=Path)
    parser.add_argument('--map',type=Path)
    args = parser.parse_args()
    PRIVATE.mkdir(exist_ok=True)
    master = PRIVATE/'W11-统一内容.json'
    json_file(master,convert(args.source))
    command = [sys.executable,'-B',str(ROOT/'scripts'/'export_module.py'),'--module','W11','--source',str(master)]
    if args.map:
        command.extend(['--map',str(args.map)])
    subprocess.run(command,check=True)
    # The existing production installation needs only two private grading
    # functions and the immutable W11 bank. Apply both in one transaction.
    schema = (ROOT/'supabase'/'01-grammar-platform.sql').read_text()
    grading = schema[schema.index('create or replace function gep_private.word_form_normalize'):schema.index('create or replace function gep_private.feedback')]
    seed = (PRIVATE/'02-W11-题库.sql').read_text()
    patch = grading+'revoke execute on function gep_private.word_form_normalize(text,text) from public, anon, authenticated;\n'
    patch += 'revoke execute on function gep_private.auto_status(jsonb,jsonb) from public, anon, authenticated;\n'
    script = seed.replace('begin;\n','begin;\n'+patch,1)
    (PRIVATE/'W11-上线-老师执行.sql').write_text(script,encoding='utf-8')


if __name__=='__main__':
    main()
