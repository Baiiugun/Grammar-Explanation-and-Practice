#!/usr/bin/env python3
"""Convert the teacher's current S01–S03 interactive HTML for the shared platform."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

from export_module import PRIVATE, ROOT, json_file, write_course_seed


def block_question(item, kind):
    question=dict(id=item['id'],display_id=item['number'],type=kind,prompt=item['prompt'],
                  explanation=item['explanation'],source=item['source'])
    if kind=='choice':
        return dict(question,english=item['stem'],options=item['options'],
                    correct='ABCD'.index(item['correct']))
    if 'source_row' in item:
        question['source_row']=item['source_row']
    return dict(question,words=[item['hints']],answer=item['answer'],variants=item['alternatives'],
                sentence_mode='syntax-blocks')


def convert_blocks(data, master):
    module=data['id']
    assert data['totals']==master['totals']
    assert data['units']==master['units']
    assert len(data['blocks'])==len(master['blocks'])
    parts=[]
    groups=[]
    pages={}
    for index,(block,original) in enumerate(zip(data['blocks'],master['blocks'])):
        assert {k:v for k,v in block.items() if k!='topics'}=={k:v for k,v in original.items() if k!='topics'}
        assert [(t['id'],t['title'],t['source']) for t in block['topics']]==[(t['id'],t['title'],t['source']) for t in original['topics']]
        block_id=block['id'].removeprefix(module+'-')
        topics={t['id']:t for t in block['topics']}
        lesson_ids=[t['id'].removeprefix(module+'-') for t in block['topics']]
        parts.append(dict(id=block['id'],title=block['title'],goal=block['goal']))
        pages[block_id]=block['pages']
        for source_group in block['groups']:
            source_id=source_group['id']
            questions=[block_question(q,kind) for kind in ('choice','write') for q in source_group[kind]]
            common=dict(part=index,title=source_group['title'],goal=block['goal'],questions=questions)
            if source_id=='board':
                group=dict(common,id=block_id,label=block['id'],kind='board',lesson_ids=lesson_ids)
            elif source_id=='warmup':
                group=dict(common,id=block_id+'W',label=block['id']+' 开场精练',kind='lesson',lesson_ids=lesson_ids)
            else:
                topic=topics[source_id]
                group=dict(common,id=source_id.removeprefix(module+'-'),label=source_id,
                           kind='lesson',lecture=topic['lesson'],lecture_source=topic['source'])
            groups.append(group)
    assert sum(q['type']=='choice' for g in groups for q in g['questions'])==data['totals']['choice']
    assert sum(q['type']=='write' for g in groups for q in g['questions'])==data['totals']['write']
    assert sum('lecture' in g for g in groups)==data['totals']['topics']
    return dict(module_id=module,title=module+' '+data['title'],version='2026-12-19-v1-全讲与板块回练',
                format='syntax-blocks',introduction=data['introduction'],parts=parts,groups=groups,
                pdf={'groups':pages},units=data['units'])


def convert(source):
    markup=source.read_text(encoding='utf-8')
    data=json.loads(re.search(r'<script[^>]*\bid="course-data"[^>]*>(.*?)</script>',markup,re.S)[1])
    master=json.loads((source.parent/'全讲练习源稿'/'全讲统一内容.json').read_text(encoding='utf-8'))
    module=data.get('id',data.get('module_id'))
    if module in ('S01','S03'):
        return convert_blocks(data,master)
    assert module=='S02' and data==master
    data['format']='syntax-sections'
    for group in data['groups']:
        for question in group['questions']:
            if question['type']=='write':
                question['sentence_mode']='syntax-sections'
    return data


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--source',type=Path,required=True,nargs='+')
    parser.add_argument('--map',type=Path)
    args=parser.parse_args()
    PRIVATE.mkdir(exist_ok=True)
    modules=[]
    for source in args.source:
        bank=convert(source)
        module=bank['module_id']
        modules.append(module)
        master=PRIVATE/f'{module}-统一内容.json'
        json_file(master,bank)
        command=[sys.executable,'-B',str(ROOT/'scripts'/'export_module.py'),'--module',module,'--source',str(master)]
        if args.map:
            command.extend(['--map',str(args.map)])
        review=source.with_name(source.name.replace('互动学习.html','板块回练.pdf'))
        if module=='S02':
            lecture=source.with_name(source.name.replace('互动学习.html','全讲讲解.pdf'))
            command.extend(['--review-pdf',str(review),'--lecture-pdf',str(lecture)])
        else:
            command.extend(['--board-pdf',str(review)])
        subprocess.run(command,check=True)
        write_course_seed([module],PRIVATE/f'{module}-上线-老师执行.sql')
    if len(modules)>1:
        write_course_seed(modules,PRIVATE/('-'.join(modules)+'-上线-老师执行.sql'))


if __name__=='__main__':
    main()
