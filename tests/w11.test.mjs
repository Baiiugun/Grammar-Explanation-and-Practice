import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const catalog=JSON.parse(await read('../docs/data/catalog.json'));
const entry=catalog.modules.find(m=>m.id==='W11');
const release=JSON.parse(await read('../docs/'+entry.versions[entry.release].path));

test('W11 preserves all rules, word forms, scopes and public/private boundaries',()=>{
  assert.equal(release.format,'word-forms');
  assert.equal(release.groups.length,79);
  assert.equal(release.groups.filter(g=>g.kind==='lesson').length,69);
  assert.equal(release.groups.filter(g=>g.kind!=='lesson').length,10);
  assert.equal(Object.keys(release.wordForms.sections).length,8);
  const all=release.groups.find(g=>g.id==='ALL');
  assert.equal(all.questions.length,760);
  assert.equal(new Set(all.questions.map(q=>q.display_id)).size,380);
  assert.equal(release.groups.find(g=>g.id==='DE').questions.length,356);
  const unique=new Map(all.questions.map(q=>[q.id,q]));
  for(const g of release.groups){
    assert.equal(new Set(g.questions.map(q=>q.id)).size,g.questions.length);
    for(const q of g.questions){
      assert.deepEqual(q,unique.get(q.id));
      for(const key of ['correct','answer','variants','explanation','target','source'])assert.ok(!Object.hasOwn(q,key));
    }
  }
});

test('W11 grading and repeatable seed work with existing grammar permissions',async t=>{
  let seed;try{seed=await read('../部署-老师执行/W11-上线-老师执行.sql');}catch(e){if(e.code==='ENOENT'){t.skip('Private local release seed required');return;}throw e;}
  const db=new PGlite();
  const q=(sql,params=[])=>db.query(sql,params);
  const scalar=async(sql,params=[])=>Object.values((await q(sql,params)).rows[0])[0];
  const grade=(payload,answer)=>scalar('select gep_private.auto_status($1::jsonb,$2::jsonb)',[JSON.stringify(payload),JSON.stringify(answer)]);
  try{
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      grant usage on schema auth to anon,authenticated;
      create function public.is_teacher() returns boolean language sql stable as $$ select false $$;`);
    await db.exec(await read('../supabase/01-grammar-platform.sql'));
    await db.exec(seed);await db.exec(seed);
    const counts=(await q(`select count(*)::int as total,
      count(*) filter(where gep_private.auto_status(payload,case when kind='choice' then payload->'correct' else payload->'answer' end)='correct')::int as correct,
      count(*) filter(where gep_private.auto_status(payload,case when kind='choice' then to_jsonb(1-(payload->>'correct')::int) else to_jsonb('wrong-word'::text) end)='incorrect')::int as incorrect
      from gep_private.questions where module_id='W11'`)).rows[0];
    assert.deepEqual(counts,{total:2790,correct:2790,incorrect:2790});
    const variants=(await q(`select count(*)::int as total,count(*) filter(where gep_private.auto_status(payload,to_jsonb(v))='correct')::int as correct
      from gep_private.questions cross join lateral jsonb_array_elements_text(payload->'variants') v where module_id='W11' and kind='write'`)).rows[0];
    assert.ok(variants.total>0);assert.equal(variants.total,variants.correct);
    const be=await scalar("select payload from gep_private.questions where module_id='W11' and question_id='W11-D62-W' limit 1");
    for(const answer of ['were and was','was/were','WAS， WERE','were was','was; were'])assert.equal(await grade(be,answer),'correct');
    for(const answer of ['was','were','was / was','was / were / was'])assert.equal(await grade(be,answer),'incorrect');
    const pair=await scalar("select payload from gep_private.questions where module_id='W11' and question_id='W11-F01-W' limit 1");
    assert.equal(await grade(pair,' cheaper / cheapest '),'correct');
    assert.equal(await grade(pair,'cheapest / cheaper'),'incorrect');
    assert.equal(await grade(pair,'cheaper / '),'incorrect');
    assert.equal(await grade({type:'write',answer:'She works here.',variants:[]},'She work here.'),'needs_review');
    await db.exec('set role anon');
    assert.equal(await scalar('select public.gep_release_status($1,$2,$3)',['W11',entry.release,release.digest]),true);
    await assert.rejects(q('select * from gep_private.questions'),/permission denied/);
    await assert.rejects(q('select public.gep_teacher_overview()'),/permission denied/);
    await assert.rejects(q("select gep_private.word_form_normalize('was','single')"),/permission denied/);
  }finally{await db.close();}
});
