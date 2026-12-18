import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';

const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const catalog=JSON.parse(await read('../docs/data/catalog.json'));
const release=async id=>{const m=catalog.modules.find(x=>x.id===id);return JSON.parse(await read('../docs/'+m.versions[m.release].path));};

test('W01 and W03 publish the original question ids, formats, lecture and audio',async()=>{
  for(const [id,choice,write,rules,audio] of [['W01',103,9,14,0],['W03',50,45,12,18]]){
    const m=await release(id),all=m.groups.find(g=>g.id==='all');
    assert.equal(m.format,'lexical');assert.equal(m.groups.filter(g=>g.kind==='lesson').length,rules);
    assert.equal(all.questions.filter(q=>q.type==='choice').length,choice);assert.equal(all.questions.filter(q=>q.type==='write').length,write);
    assert.equal(new Set(all.questions.map(q=>q.display_id)).size,choice+write);
    assert.equal((m.lexical.lecture.match(/class="lesson-card"/g)||[]).length,rules);assert.equal(Object.keys(m.lexical.audio).length,audio);
    assert.ok(m.lexical.overview.includes('data-course-pdf="lecture"')&&m.lexical.overview.includes('data-course-pdf="review"'));
    assert.ok(!m.lexical.lecture.includes('href="../'));
    for(const path of Object.values(m.paperFiles))assert.ok((await readFile(new URL('../docs/'+path,import.meta.url))).length>0);
    for(const q of all.questions){
      assert.ok(q.prompt&&q.prompt_html);
      assert.ok(!/data-(key|allowed)=/.test(q.prompt_html));
      for(const field of ['correct','answer','variants','explanation'])assert.ok(!Object.hasOwn(q,field));
      if(q.audio)assert.ok(m.lexical.audio[q.audio].startsWith('data:audio/mpeg;base64,'));
    }
    const original=new Map(all.questions.map(q=>[q.id,q]));
    for(const g of m.groups)for(const q of g.questions)assert.deepEqual(q,original.get(q.id));
  }
  const w01=await release('W01');assert.ok(w01.groups.find(g=>g.id==='mixed').questions.every(q=>q.options.length===4));
});

test('combined lexical releases are idempotent and degree pairs accept source variants',async t=>{
  let seed;try{seed=await read('../部署-老师执行/W01-W03-W11-上线-老师执行.sql');}catch(e){if(e.code==='ENOENT'){t.skip('Private local release seed required');return;}throw e;}
  const db=new PGlite();const q=(s,p=[])=>db.query(s,p),scalar=async(s,p=[])=>Object.values((await q(s,p)).rows[0])[0];
  try{
    await db.exec(`create role anon;create role authenticated;create schema auth;create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;grant usage on schema auth to anon,authenticated;create function public.is_teacher() returns boolean language sql stable as $$ select false $$;`);
    await db.exec(await read('../supabase/01-grammar-platform.sql'));await db.exec(seed);await db.exec(seed);
    const counts=(await q(`select module_id,count(*)::int as total,count(*) filter(where gep_private.auto_status(payload,case when kind='choice' then payload->'correct' else payload->'answer' end)='correct')::int as correct,
      count(*) filter(where gep_private.auto_status(payload,case when kind='choice' then to_jsonb(mod((payload->>'correct')::int+1,jsonb_array_length(payload->'options'))) else to_jsonb('wrong-word'::text) end)='incorrect')::int as incorrect
      from gep_private.questions group by module_id order by module_id`)).rows;
    assert.deepEqual(counts,[{module_id:'W01',total:224,correct:224,incorrect:224},{module_id:'W03',total:190,correct:190,incorrect:190},{module_id:'W11',total:2790,correct:2790,incorrect:2790}]);
    const variants=(await q(`select count(*)::int as total,count(*) filter(where gep_private.auto_status(payload,to_jsonb(v))='correct')::int as correct from gep_private.questions cross join lateral jsonb_array_elements_text(payload->'variants') v where module_id='W03' and kind='write'`)).rows[0];
    assert.equal(variants.total,24);assert.equal(variants.correct,24);
    const degree=await scalar("select payload from gep_private.questions where module_id='W03' and question_id='W03-M24' limit 1");
    for(const value of ['farther / farthest','further / the furthest','farther / the furthest','further/farthest'])assert.equal(await scalar('select gep_private.auto_status($1::jsonb,$2::jsonb)',[JSON.stringify(degree),JSON.stringify(value)]),'correct');
    assert.equal(await scalar('select gep_private.auto_status($1::jsonb,$2::jsonb)',[JSON.stringify(degree),JSON.stringify('farthest / farther')]),'incorrect');
    await db.exec('set role anon');for(const id of ['W01','W03','W11']){const m=await release(id);assert.equal(await scalar('select public.gep_release_status($1,$2,$3)',[id,m.release,m.digest]),true);}
    await assert.rejects(q('select public.gep_teacher_overview()'),/permission denied/);
  }finally{await db.close();}
});
