#!/usr/bin/env python3
"""Export the approved continuous W01/W03 HTML and its private answer bank."""
from __future__ import annotations

import argparse
from dataclasses import dataclass, field
from html import unescape
from html.parser import HTMLParser
from itertools import product
import json
from pathlib import Path
import re
import subprocess
import sys

from export_module import PRIVATE, ROOT, json_file, write_course_seed
from export_w11 import scoped_style

VOID={'area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'}


@dataclass
class Element:
    tag: str
    attrs: dict
    start: str = ''
    end: str = ''
    children: list = field(default_factory=list)

    def inner(self):
        return ''.join(child.html() if isinstance(child,Element) else child for child in self.children)

    def html(self):
        return self.start+self.inner()+self.end

    def text(self):
        return unescape(''.join((' ' if child.tag=='br' else child.text()) if isinstance(child,Element) else child for child in self.children))

    def has_class(self,name):
        return name in self.attrs.get('class','').split()

    def find_all(self, predicate):
        result=[]
        for child in self.children:
            if isinstance(child,Element):
                if predicate(child):
                    result.append(child)
                result.extend(child.find_all(predicate))
        return result

    def one(self,predicate):
        return next(iter(self.find_all(predicate)))


class Tree(HTMLParser):
    def __init__(self,html):
        super().__init__(convert_charrefs=False)
        self.root=Element('root',{})
        self.stack=[self.root]
        self.feed(html)

    def handle_starttag(self,tag,attrs):
        node=Element(tag,dict(attrs),self.get_starttag_text())
        self.stack[-1].children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self,tag,attrs):
        self.stack[-1].children.append(Element(tag,dict(attrs),self.get_starttag_text()))

    def handle_endtag(self,tag):
        if self.stack[-1].tag==tag:
            self.stack[-1].end=f'</{tag}>'
            self.stack.pop()

    def handle_data(self,data):
        self.stack[-1].children.append(data)

    def handle_entityref(self,name):
        self.handle_data(f'&{name};')

    def handle_charref(self,name):
        self.handle_data(f'&#{name};')


def clean_links(markup,files):
    def link(match):
        href,body=match[2],match[3]
        if href in files:
            return match[1].replace(f'href="{href}"',f'href="#" data-course-pdf="{files[href]}"')+body+'</a>'
        if href.startswith(('#','https://','http://')):
            return match[0]
        # Local source-book paths cannot be resolved from the public site.
        # Keep the original bibliographic text within the lesson.
        return '<span class="source-reference">'+body+'</span>'
    return re.sub(r'(<a\b[^>]*?href="([^"]+)"[^>]*>)(.*?)</a>',link,markup,flags=re.S)


def strip_text(element):
    return re.sub(r'\s+',' ',element.text()).strip()


def extract_question(module,card):
    display_id=card.attrs['data-id']
    prompt=card.one(lambda n:n.has_class('qprompt'))
    feedback=card.one(lambda n:n.has_class('feedback'))
    reason=feedback.one(lambda n:n.tag=='p')
    common=dict(id=f'{module}-{display_id}',display_id=display_id, source=f'{module} · {display_id}',
                prompt=strip_text(prompt),prompt_html=prompt.inner(),explanation=strip_text(reason))
    audio=card.find_all(lambda n:'data-say' in n.attrs)
    if audio:
        common['audio']=audio[0].attrs['data-say']
    if 'data-key' in card.attrs:
        options=[];option_html=[]
        for button in card.find_all(lambda n:n.has_class('option')):
            assert int(button.attrs['data-option'])==len(options)
            parts=[child for child in button.children if not isinstance(child,Element) or not child.has_class('opt-letter')]
            html=''.join(child.html() if isinstance(child,Element) else child for child in parts)
            label=''.join(child.text() if isinstance(child,Element) else unescape(child) for child in parts).strip()
            options.append(label);option_html.append(html)
        wrapper=card.one(lambda n:n.has_class('options'))
        return dict(common,type='choice',options=options,option_html=option_html,option_class=wrapper.attrs['class'],correct=int(card.attrs['data-key']))
    fields=card.find_all(lambda n:n.has_class('write-input'))
    assert len(fields) in (1,2)
    labels=[x.attrs['data-label'] for x in fields]
    allowed=[json.loads(x.attrs['data-allowed']) for x in fields]
    combinations=[' / '.join(parts) for parts in product(*allowed)]
    mode='degree-pair' if labels==['比较级','最高级'] else 'single'
    words=[strip_text(n) for n in prompt.find_all(lambda n:n.tag=='strong')]
    return dict(common,type='write',words=words or [common['prompt']],field_labels=labels,
                word_form_mode=mode,answer=combinations[0],variants=combinations[1:])


def convert(source):
    html=source.read_text(encoding='utf-8')
    data=json.loads(re.search(r'<script type="application/json" id="course-data">(.*?)</script>',html,re.S)[1])
    module=data['code'];assert module in ('W01','W03')
    root=Tree(html).root
    files={source.name.replace('互动学习.html','讲解.pdf'):'lecture',source.name.replace('互动学习.html','练习.pdf'):'review'}
    overview=root.one(lambda n:n.attrs.get('id')=='overview-panel')
    lecture=root.one(lambda n:n.attrs.get('id')=='lesson-panel')
    cards=root.find_all(lambda n:n.has_class('qcard'))
    grouped={g['id']:[] for g in data['groups']}
    for card in cards:
        grouped[card.attrs['data-group']].append(extract_question(module,card))
    chapters=list(dict.fromkeys(g['chapter'] for g in data['groups']))
    groups=[]
    for g in data['groups']:
        qs=grouped[g['id']]
        assert sum(q['type']=='choice' for q in qs)==g['choose'] and sum(q['type']=='write' for q in qs)==g['write']
        numbered=g['title'].split('　',1)
        label=f'专项 {numbered[0]}' if len(numbered)==2 else '综合回练'
        title=numbered[-1]
        groups.append(dict(id=g['id'],kind='final' if g['id']=='mixed' else 'lesson',part=chapters.index(g['chapter']),
                           label=label,title=title,source_title=g['title'],range=g['range'],goal='按本组要求选择或写出词形，整组提交。',questions=qs))
    all_questions=[q for g in groups for q in g['questions']]
    assert len(all_questions)==len(cards)==len({q['id'] for q in all_questions})
    groups.append(dict(id='all',kind='board',part=len(chapters)-1,label='全部练习',title='全讲题库',source_title='全部练习',goal='按知识点顺序练习全讲题库。',questions=all_questions))
    style=re.search(r'<style>(.*?)</style>',html,re.S)[1]
    audio=json.loads(re.search(r'window.courseAudio=(\{.*?\});',html,re.S)[1])
    assert all(q.get('audio','') in audio or not q.get('audio') for q in all_questions)
    return dict(module_id=module,title=module+' '+data['title'],version='2026-12-18-v1-连续讲练',format='lexical',
                parts=[{'title':p} for p in chapters],groups=groups,
                lexical=dict(overview=clean_links(overview.inner(),files),lecture=clean_links(lecture.inner(),files),
                             style=scoped_style(style,'.lexical-content'),audio=audio,mixedIntro=data['mixedIntro'],
                             chooseIntro=data['chooseIntro'],writeIntro=data['writeIntro']))


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--source',type=Path,required=True,nargs='+')
    args=parser.parse_args()
    PRIVATE.mkdir(exist_ok=True)
    for source in args.source:
        master=convert(source);module=master['module_id']
        master_path=PRIVATE/f'{module}-统一内容.json';json_file(master_path,master)
        lecture=source.with_name(source.name.replace('互动学习.html','讲解.pdf'))
        review=source.with_name(source.name.replace('互动学习.html','练习.pdf'))
        subprocess.run([sys.executable,'-B',str(ROOT/'scripts'/'export_module.py'),'--module',module,'--source',str(master_path),'--lecture-pdf',str(lecture),'--review-pdf',str(review)],check=True)
        write_course_seed([module],PRIVATE/f'{module}-上线-老师执行.sql')
    if all((PRIVATE/f'02-{m}-题库.sql').exists() for m in ['W01','W03','W11']):
        write_course_seed(['W01','W03','W11'],PRIVATE/'W01-W03-W11-上线-老师执行.sql')


if __name__=='__main__':
    main()
