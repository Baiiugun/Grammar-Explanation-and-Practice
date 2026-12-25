#!/usr/bin/env python3
"""Release one canonical course bank to the public website and private SQL seed.

The master includes reference answers and exact lecture HTML. Published data
contains the same question IDs, prompts, options and order, but answer keys are
loaded from the teacher's database only after a submission.
"""
from __future__ import annotations
import argparse,hashlib,json,re,shutil
from pathlib import Path
if __package__:
    from .validate_lecture import LectureValidationError, validate_lecture, validate_supplement
else:
    from validate_lecture import LectureValidationError, validate_lecture, validate_supplement

ROOT=Path(__file__).resolve().parents[1]
PUBLIC=ROOT/'docs'/'data'
PRIVATE=ROOT/'部署-老师执行'
ANSWER_FIELDS={'correct','answer','variants','explanation','target','source','origin_id','source_row'}

def canonical(value):
    return json.dumps(value,ensure_ascii=False,separators=(',',':'),sort_keys=True)
def json_file(p,value):
    p.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def sql_literal(value):
    return "'"+str(value).replace("'","''")+"'"
def sql_json(value):
    return sql_literal(canonical(value))+'::jsonb'
def load_catalog(map_file):
    path=PUBLIC/'catalog.json'
    old={x['id']:x for x in json.loads(path.read_text())['modules']} if path.exists() else {}
    if not map_file:
        return list(old.values())
    new=[]
    for match in re.finditer(r'^### ((?:W|S)\d{2}) (.*?) · (.*?)$',map_file.read_text(encoding='utf-8'),re.M):
        module_id,title,duration=match.groups()
        item=dict(id=module_id,title=title,category='词法' if module_id.startswith('W') else '句法',duration=duration)
        new.append(dict(item, **{k:v for k,v in old.get(module_id,{}).items() if k not in item}))
    return new
def validate(bank):
    seen=set()
    word_forms=bank.get('format')=='word-forms'
    lexical=bank.get('format')=='lexical'
    syntax_blocks=bank.get('format')=='syntax-blocks'
    syntax_sections=bank.get('format')=='syntax-sections'
    for group in bank['groups']:
        validate_lecture(group.get('lecture', ''), f"{bank.get('module_id', '课程')} / {group['id']}")
        assert re.fullmatch(r'[A-Za-z0-9-]+',group['id'])
        assert group['id'] not in seen
        seen.add(group['id'])
        assert group['questions']
        question_ids=set()
        for i,q in enumerate(group['questions'],1):
            assert q['id'] not in question_ids
            question_ids.add(q['id'])
            if word_forms:
                assert q['id']==f'W11-{q["display_id"]}-{"C" if q["type"]=="choice" else "W"}'
            elif lexical or syntax_sections:
                assert q['id']==f'{bank["module_id"]}-{q["display_id"]}'
            elif syntax_blocks:
                assert q['id'].startswith(bank['module_id']+'-') and q['display_id']
            else:
                assert q['id'].endswith(f'-{group["id"]}-{i:02}')
            assert re.fullmatch(r'[A-Za-z0-9-]+',q['id'])
            if q['type']=='choice':
                assert 0<=q['correct']<len(q['options'])
            else:
                assert q['type']=='write' and q['answer'] and q['words']
def seed(module,version,digest,bank):
    values=[f'-- Module {module}; immutable release {version}', 'begin;',
            f'insert into gep_private.releases(module_id,version,title,digest) values ({sql_literal(module)},{sql_literal(version)},{sql_literal(bank["title"])},{sql_literal(digest)}) on conflict (module_id,version) do nothing;',
            f"do $$ begin if not exists(select 1 from gep_private.releases where module_id={sql_literal(module)} and version={sql_literal(version)} and digest={sql_literal(digest)}) then raise exception 'Release mismatch'; end if; end $$;"]
    rows=[];questions=[];payloads={};group_refs=[]
    for i,g in enumerate(bank['groups'],1):
        rows.append('('+','.join([sql_literal(module),sql_literal(version),sql_literal(g['id']),sql_literal(g['label']),sql_literal(g['title']),sql_literal(g['kind']),str(i),str(len(g['questions']))])+')')
        group_refs.append('('+sql_literal(g['id'])+',ARRAY['+','.join(sql_literal(q['id']) for q in g['questions'])+']::text[])')
        for j,q in enumerate(g['questions'],1):
            payload=canonical(q)
            if q['id'] in payloads:
                assert payloads[q['id']]==payload, f'Different payload for shared question {q["id"]}'
            else:
                payloads[q['id']]=payload
            questions.append('('+','.join([sql_literal(module),sql_literal(version),sql_literal(g['id']),sql_literal(q['id']),str(j),sql_literal(q['type']),sql_json(q)])+')')
    values.append('insert into gep_private.groups(module_id,version,group_id,label,title,kind,position,question_count) values\n'+',\n'.join(rows)+'\non conflict (module_id,version,group_id) do nothing;')
    if len(payloads)==len(questions):
        values.append('insert into gep_private.questions(module_id,version,group_id,question_id,position,kind,payload) values\n'+',\n'.join(questions)+'\non conflict (module_id,version,group_id,question_id) do nothing;')
    else:
        # A focused and a mixed group can reference the same immutable question.
        payload_rows=['('+sql_literal(qid)+','+sql_literal(payload)+'::jsonb)' for qid,payload in payloads.items()]
        values.append('with question_payloads(question_id,payload) as (values\n'+',\n'.join(payload_rows)+'),\n'
                      'group_refs(group_id,ids) as (values\n'+',\n'.join(group_refs)+')\n'
                      'insert into gep_private.questions(module_id,version,group_id,question_id,position,kind,payload)\n'
                      'select '+sql_literal(module)+','+sql_literal(version)+",g.group_id,q.question_id,r.position::integer,q.payload->>'type',q.payload\n"
                      'from group_refs g cross join lateral unnest(g.ids) with ordinality r(question_id,position)\n'
                      'join question_payloads q on q.question_id=r.question_id\n'
                      'on conflict (module_id,version,group_id,question_id) do nothing;')
    values.append(f"do $$ begin if (select count(*) from gep_private.groups where module_id={sql_literal(module)} and version={sql_literal(version)}) <> {len(rows)} or (select count(*) from gep_private.questions where module_id={sql_literal(module)} and version={sql_literal(version)}) <> {len(questions)} then raise exception 'Incomplete module seed'; end if; end $$;")
    values.append('commit;\n')
    return '\n'.join(values)
def write_course_seed(modules, output):
    """Install the current grading functions and release seeds atomically."""
    schema=(ROOT/'supabase'/'01-grammar-platform.sql').read_text()
    grading=schema[schema.index('create or replace function gep_private.word_form_normalize'):schema.index('create or replace function gep_private.feedback')]
    grading+='revoke execute on function gep_private.word_form_normalize(text,text) from public, anon, authenticated;\n'
    grading+='revoke execute on function gep_private.syntax_sentence_normalize(text,text) from public, anon, authenticated;\n'
    grading+='revoke execute on function gep_private.auto_status(jsonb,jsonb) from public, anon, authenticated;\n'
    bodies=[]
    for module in modules:
        seed_text=(PRIVATE/f'02-{module}-题库.sql').read_text().strip()
        comment,body=seed_text.split('begin;\n',1)
        assert body.endswith('commit;')
        bodies.append(comment+body[:-len('commit;')])
    output.write_text('begin;\n'+grading+'\n'.join(bodies)+'commit;\n',encoding='utf-8')

def database_schema():
    return '\n'.join((ROOT/'supabase'/name).read_text(encoding='utf-8') for name in
                     ('01-grammar-platform.sql','02-teacher-management.sql',
                      '03-roster-links.sql','04-practice-details.sql'))

def public_bank(master,module,version,digest):
    groups=[dict(g,questions=[{k:v for k,v in q.items() if k not in ANSWER_FIELDS} for q in g['questions']]) for g in master['groups']]
    public={k:v for k,v in master.items() if k not in ('groups','legacy_excluded')}
    public.update(module_id=module,release=version,digest=digest,groups=groups)
    return public

def without_lectures(bank):
    return dict(bank,groups=[{k:v for k,v in g.items() if k!='lecture'} for g in bank['groups']])

def publish_lecture_only(args,master,module):
    """Keep the installed question release when only its classroom text changes."""
    catalog=load_catalog(None)
    item=next(i for i in catalog if i['id']==module and i.get('published'))
    version=item['release']
    entry=item['versions'][version]
    existing=json.loads((ROOT/'docs'/entry['path']).read_text(encoding='utf-8'))
    candidate=public_bank(master,module,version,entry['digest'])
    candidate['paperFiles']=existing['paperFiles']
    assert without_lectures(candidate)==without_lectures(existing), 'Non-lecture public content changed'
    seed_path=PRIVATE/f'02-{module}-题库.sql'
    assert seed(module,version,entry['digest'],master)==seed_path.read_text(encoding='utf-8'), 'Private question bank changed'
    for key,file in [('review',args.review_pdf),('board',args.board_pdf),('lecture',args.lecture_pdf)]:
        if file:
            assert file.read_bytes()==(ROOT/'docs'/existing['paperFiles'][key]).read_bytes(), f'{key} PDF changed'
    supplement=args.supplement or args.source.with_name('全讲课堂补充.json')
    extra=json.loads(supplement.read_text(encoding='utf-8'))
    validate_supplement(extra, f'{module} / 讲解补充')
    revision=dict(module_id=module,release=version,
                  source_digest=hashlib.sha256(canonical(master).encode()).hexdigest(),
                  lectures={g['id']:g.get('lecture','') for g in master['groups']},supplement=extra)
    content=(json.dumps(revision,ensure_ascii=False,indent=2)+'\n').encode()
    digest=hashlib.sha256(content).hexdigest()
    name=f'{module.lower()}-{digest[:12]}-lecture.json'
    (PUBLIC/name).write_bytes(content)
    entry['lecture']={'path':'data/'+name,'digest':digest}
    json_file(PUBLIC/'catalog.json',{'name':'Grammar Explanation and Practice','modules':catalog})
    json_file(PRIVATE/f'{module}-讲解发布核对.json',dict(module_id=module,version=version,question_digest=entry['digest'],
                  source_digest=revision['source_digest'],lecture_digest=digest,public_file='data/'+name,
                  groups=len(master['groups']),questions=sum(len(g['questions']) for g in master['groups'])))
    print(module,'lecture revision',digest[:12],'retains question release',version)

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--module',required=True)
    p.add_argument('--source',required=True,type=Path)
    p.add_argument('--map',type=Path)
    p.add_argument('--review-pdf',type=Path)
    p.add_argument('--board-pdf',type=Path)
    p.add_argument('--lecture-pdf',type=Path)
    p.add_argument('--supplement',type=Path,help='Unnumbered lecture material exported from the same classroom source')
    p.add_argument('--lecture-only',action='store_true',help='Publish verified lecture-only changes without replacing the installed question release')
    args=p.parse_args()
    module=args.module.upper()
    master=json.loads(args.source.read_text())
    validate(master)
    if 'module_id' in master:
        assert master['module_id']==module
    if args.lecture_only:
        publish_lecture_only(args,master,module)
        return
    supplement=args.supplement or args.source.with_name('全讲课堂补充.json')
    extra=json.loads(supplement.read_text(encoding='utf-8')) if supplement.exists() else None
    validate_supplement(extra, f'{module} / 讲解补充')
    digest=hashlib.sha256(canonical(master).encode()).hexdigest()
    version=master['version']+'-'+digest[:12]
    PUBLIC.mkdir(parents=True,exist_ok=True);PRIVATE.mkdir(parents=True,exist_ok=True)
    public=public_bank(master,module,version,digest)
    groups=public['groups']
    stem=module.lower()+'-'+digest[:12]
    pdf={}
    for key,path in [('review',args.review_pdf),('board',args.board_pdf),('lecture',args.lecture_pdf)]:
        if path:
            name=f'{stem}-{key}.pdf'
            shutil.copy2(path,PUBLIC/name)
            pdf[key]='data/'+name
    public['paperFiles']=pdf
    json_file(PUBLIC/(stem+'.json'),public)
    count=sum(len(g['questions']) for g in groups)
    catalog=load_catalog(args.map)
    item=next((i for i in catalog if i['id']==module),None)
    if item is None:
        item={'id':module,'title':master['title'],'category':'词法' if module.startswith('W') else '句法'}
        catalog.append(item)
    versions=item.get('versions',{})
    versions[version]={'path':'data/'+stem+'.json','digest':digest}
    if supplement.exists():
        extra_name=stem+'-supplement.json'
        json_file(PUBLIC/extra_name,extra)
        versions[version]['supplement']={'path':'data/'+extra_name,'digest':hashlib.sha256((PUBLIC/extra_name).read_bytes()).hexdigest()}
    item.update(published=True,release=version,versions=versions,question_count=count,group_count=len(groups),paperFiles=pdf)
    if master.get('format')=='word-forms':
        item.update(format='word-forms',word_form_count=master['wordForms']['total'],rule_count=sum(g['kind']=='lesson' for g in groups))
    elif master.get('format')=='lexical':
        item.update(format='lexical',course_title=master['title'].split(' ',1)[1],question_count=len({q['id'] for g in groups for q in g['questions']}),knowledge_count=sum(g['kind']=='lesson' for g in groups))
    elif master.get('format') in ('syntax-blocks','syntax-sections'):
        item.update(format=master['format'],knowledge_count=sum(bool(g.get('lecture')) and g['kind']=='lesson' for g in groups))
    json_file(PUBLIC/'catalog.json',{'name':'Grammar Explanation and Practice','modules':catalog})
    seed_text=seed(module,version,digest,master)
    seed_path=PRIVATE/f'02-{module}-题库.sql';seed_path.write_text(seed_text,encoding='utf-8')
    schema=database_schema()
    (PRIVATE/'01-语法平台数据库.sql').write_text(schema,encoding='utf-8')
    (PRIVATE/f'一次运行-语法平台与{module}题库.sql').write_text(schema+'\n'+seed_text,encoding='utf-8')
    json_file(PRIVATE/f'{module}-发布核对.json',dict(module_id=module,version=version,digest=digest,groups=len(groups),questions=count,public_file=str(PUBLIC/(stem+'.json')),seed_file=str(seed_path)))
    print(module,'release',version,len(groups),'groups',count,'questions')
if __name__=='__main__':
    try:
        main()
    except LectureValidationError as error:
        raise SystemExit(str(error)) from None
