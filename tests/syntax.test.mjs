import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const catalog=JSON.parse(await read('../docs/data/catalog.json'));
const entry=id=>catalog.modules.find(m=>m.id===id);
const release=async id=>JSON.parse(await read('../docs/'+entry(id).versions[entry(id).release].path));

test('S01–S03 publish all source question numbers and S04 retains the installed exercise release',async()=>{
  for(const [id,groupCount,choice,write,topics] of [['S01',18,92,167,12],['S02',23,95,93,17],['S03',20,100,217,14]]){
    const bank=await release(id),questions=bank.groups.flatMap(g=>g.questions);
    assert.equal(bank.groups.length,groupCount);
    assert.equal(questions.filter(q=>q.type==='choice').length,choice);
    assert.equal(questions.filter(q=>q.type==='write').length,write);
    assert.equal(new Set(questions.map(q=>q.id)).size,choice+write);
    assert.equal(bank.groups.filter(g=>g.kind==='lesson'&&g.lecture).length,topics);
    for(const q of questions){
      assert.ok(q.id.startsWith(id+'-')&&q.display_id&&q.prompt);
      for(const field of ['correct','answer','variants','explanation','source_row'])assert.ok(!Object.hasOwn(q,field));
      if(q.type==='write')assert.ok(q.words.length&&q.sentence_mode===bank.format);
    }
    for(const pdf of Object.values(bank.paperFiles))assert.ok((await readFile(new URL('../docs/'+pdf,import.meta.url))).length>0);
  }
  const s01=await release('S01'),s02=await release('S02'),s03=await release('S03');
  assert.ok(s01.groups.find(g=>g.id==='05Q').lecture);
  assert.equal(s01.groups.find(g=>g.id==='B01').questions.find(q=>q.type==='write').display_id,'13');
  assert.equal(s02.groups.find(g=>g.id==='99').questions.length,30);
  assert.ok(s03.groups.find(g=>g.id==='07T').lecture);

  const s04=await release('S04'),version=entry('S04').versions[entry('S04').release];
  assert.ok(s04.release.endsWith('03916cd4730e'));
  const bytes=await readFile(new URL('../docs/'+version.lecture.path,import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),version.lecture.digest);
  const revision=JSON.parse(bytes);
  assert.equal(revision.release,s04.release);
  assert.deepEqual(Object.keys(revision.lectures).sort(),s04.groups.map(g=>g.id).sort());
  assert.equal(Object.values(revision.lectures).filter(Boolean).length,30);
  assert.equal(Object.values(revision.lectures).join('').match(/<img\b/g).length,16);
  assert.ok(revision.supplement.after['12'].includes('一般现在时小结'));
});

test('new sentence seeds run twice and preserve the existing question and word-form grading',async t=>{
  let migration;
  try{migration=await read('../部署-老师执行/S01-S02-S03-上线-老师执行.sql');}
  catch(e){if(e.code==='ENOENT'){t.skip('Private release seed required');return;}throw e;}
  const db=new PGlite();
  const q=(sql,args=[])=>db.query(sql,args);
  const scalar=async(sql,args=[])=>Object.values((await q(sql,args)).rows[0])[0];
  try{
    await db.exec("create role anon;create role authenticated;create schema auth;create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;grant usage on schema auth to anon,authenticated;create function public.is_teacher() returns boolean language sql stable as $$ select false $$;");
    await db.exec(await read('../supabase/01-grammar-platform.sql'));
    await db.exec(await read('../部署-老师执行/02-S04-题库.sql'));
    await db.exec(await read('../部署-老师执行/W01-W03-W11-上线-老师执行.sql'));
    await db.exec(migration);
    await db.exec(migration);
    const s05 = await read('../部署-老师执行/02-S05-题库.sql');
    await db.exec(s05);
    await db.exec(s05);
    const counts=(await q("select module_id,count(*)::int total,count(*) filter(where gep_private.auto_status(payload,case when kind='choice' then payload->'correct' else payload->'answer' end)='correct')::int graded from gep_private.questions group by module_id order by module_id")).rows;
    assert.deepEqual(counts.map(r=>r.total),[259,188,317,282,296,224,190,2790]);
    for(const row of counts)assert.equal(row.graded,row.total,row.module_id);
    const variants=(await q("select count(*)::int total,count(*) filter(where gep_private.auto_status(payload,to_jsonb(v))='correct')::int graded from gep_private.questions cross join lateral jsonb_array_elements_text(payload->'variants') v where module_id in ('S01','S02','S03') and kind='write'")).rows[0];
    assert.deepEqual(variants,{total:134,graded:134});
    for(const [mode,a,b,expected] of [
      ['syntax-blocks',"She's been here.",'She has been here.',true],
      ['syntax-blocks',"It's 8.30.",'It is 8:30.',true],
      ['syntax-blocks',"It's 8.30.",'It is 8:40.',false],
      ['syntax-sections',"She'll call me.",'She will call me.',true],
    ])assert.equal(await scalar('select gep_private.syntax_sentence_normalize($1,$2)=gep_private.syntax_sentence_normalize($3,$2)',[a,mode,b]),expected);
    await db.exec('set role anon');
    for(const m of catalog.modules.filter(m=>m.published))
      assert.equal(await scalar('select public.gep_release_status($1,$2,$3)',[m.id,m.release,m.versions[m.release].digest]),true);
    await assert.rejects(q('select * from gep_private.questions'),/permission denied/);
    await assert.rejects(q('select public.gep_teacher_overview()'),/permission denied/);
    await assert.rejects(q("select gep_private.syntax_sentence_normalize('foo','syntax-blocks')"),/permission denied/);
  }finally{await db.close();}
});
