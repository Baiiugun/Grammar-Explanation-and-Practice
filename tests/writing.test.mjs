import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const teacher='10000000-0000-4000-8000-000000000001';

test('Blank writing submissions reveal every reference, preserve actual answers and progress, and survive reload',async t=>{
  const catalog=JSON.parse(await read('../docs/data/catalog.json'));
  const published=catalog.modules.filter(m=>m.published);
  assert.ok(published.length,'Published courses required');
  const expectedGroups=new Map(),seeds=[],missingSeeds=[];
  const groupKey=(module,version,group)=>JSON.stringify([module,version,group]);
  for(const entry of published){
    const bank=JSON.parse(await read('../docs/'+entry.versions[entry.release].path));
    assert.equal(bank.module_id,entry.id);
    assert.equal(bank.release,entry.release);
    for(const group of bank.groups){
      const writes=group.questions.filter(q=>q.type==='write').map(q=>q.id).sort();
      if(writes.length)expectedGroups.set(groupKey(entry.id,entry.release,group.id),writes);
    }
    try{seeds.push(await read('../部署-老师执行/02-'+entry.id+'-题库.sql'));}
    catch(error){if(error.code!=='ENOENT')throw error;missingSeeds.push(entry.id);}
  }
  // A public checkout has no private seeds. A local release must include every
  // published course; missing the latest seed must never silently reduce coverage.
  if(missingSeeds.length===published.length){t.skip('Private local release seeds required');return;}
  assert.deepEqual(missingSeeds,[],'Missing private seed for published course');
  const db=new PGlite();
  const q=(sql,args=[])=>db.query(sql,args);
  const scalar=async(sql,args=[])=>Object.values((await q(sql,args)).rows[0])[0];
  const rpc=(name,...args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args);
  const as=async(role,uid='')=>{await db.exec('reset role; set role '+role);await q("select set_config('request.jwt.claim.sub',$1,false)",[uid]);};
  try{
    await db.exec(`create role anon;create role authenticated;create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema auth to anon,authenticated;
      create function public.is_teacher() returns boolean language sql stable as $$ select auth.uid()='${teacher}'::uuid $$;
      grant execute on function public.is_teacher() to authenticated;`);
    await db.exec(await read('../supabase/01-grammar-platform.sql'));
    for(const seed of seeds)await db.exec(seed);
    const migration=await read('../supabase/02-teacher-management.sql');
    await db.exec(migration);
    const groups=(await q(`select module_id,version,group_id,jsonb_object_agg(question_id,payload->'answer') as answers
      from gep_private.questions where kind='write' group by module_id,version,group_id order by module_id,group_id`)).rows;
    const installedGroups=new Map(groups.map(g=>[groupKey(g.module_id,g.version,g.group_id),Object.keys(g.answers).sort()]));
    assert.deepEqual(installedGroups,expectedGroups,'Every published writing group and question must exist in the current seed');
    const mixed=groups.find(g=>g.module_id==='S03'&&g.group_id==='B01');
    const choices=await scalar("select jsonb_object_agg(question_id,payload->'correct') from gep_private.questions where module_id=$1 and version=$2 and group_id=$3 and kind='choice'",[mixed.module_id,mixed.version,mixed.group_id]);
    await as('authenticated',teacher);
    const s=await rpc('gep_teacher_issue_student','EMPTY',false);
    const assignment=(await rpc('gep_teacher_assign',[s.student_id],mixed.module_id,mixed.version,[mixed.group_id],null,'Blank task')).assignment_ids[0];
    const params=(g,task=null)=>[s.code,s.key,g.module_id,g.version,g.group_id,task];
    const state=(g,task=null)=>rpc('gep_state',...params(g,task));
    const submit=(g,kind,answers,task=null,nonce=randomUUID(),token='')=>rpc('gep_submit',s.code,s.key,g.module_id,g.version,g.group_id,kind,task,JSON.stringify(answers),nonce,token);
    await as('anon');
    assert.equal(await rpc('gep_write_blank_status'),true);
    assert.equal(await rpc('gep_management_status'),true);
    for(const entry of published){
      assert.equal(await rpc('gep_release_status',entry.id,entry.release,entry.versions[entry.release].digest),true,entry.id+' release');
    }
    let total=0;
    for(const group of groups){
      const before=await state(group);
      assert.deepEqual(before.feedback,{});
      const result=await submit(group,'write',{});
      assert.deepEqual(Object.keys(result.feedback).sort(),Object.keys(group.answers).sort());
      for(const [id,answer] of Object.entries(group.answers)){
        assert.equal(result.feedback[id].given,'');
        assert.equal(result.feedback[id].status,'unanswered');
        assert.equal(result.feedback[id].answer,answer);
        total++;
      }
      const restored=await state(group);
      assert.deepEqual(restored.feedback,result.feedback);
      assert.deepEqual(restored.drafts.write,{});
    }
    assert.equal(total,[...expectedGroups.values()].reduce((sum,ids)=>sum+ids.length,0));
    await assert.rejects(submit(mixed,'choice',{},assignment),/Submit at least one answer/);
    const nonce=randomUUID(),blank=await submit(mixed,'write',{},assignment,nonce);
    assert.equal((await submit(mixed,'write',{},assignment,nonce)).attempt_id,blank.attempt_id);
    let task=(await rpc('gep_student_tasks',s.code,s.key))[0];
    assert.equal(task.answered,0);
    assert.equal(task.submitted,Object.keys(mixed.answers).length);
    assert.equal(task.status,'in_progress');
    await submit(mixed,'choice',choices,assignment);
    task=(await rpc('gep_student_tasks',s.code,s.key))[0];
    assert.equal(task.status,'completed');
    assert.equal(task.answered,Object.keys(choices).length);
    assert.equal(task.submitted,task.total);
    const lexical=groups.find(g=>g.module_id==='W03'&&g.group_id==='f5');
    const [correct,partial,empty]=Object.keys(lexical.answers);
    const partialAnswer=lexical.answers[partial].split(' / ')[0]+' / ';
    const filled=await submit(lexical,'write',{[correct]:lexical.answers[correct],[partial]:partialAnswer,[empty]:'  '});
    assert.equal(filled.feedback[correct].status,'correct');
    assert.equal(filled.feedback[partial].given,partialAnswer);
    assert.equal(filled.feedback[partial].status,'incorrect');
    assert.equal(filled.feedback[empty].status,'unanswered');
    assert.equal(Object.keys(filled.feedback).length,Object.keys(lexical.answers).length);
    await as('authenticated',teacher);
    let overview=await rpc('gep_teacher_overview');
    assert.equal(overview.students[0].pending_writes,0);
    assert.equal(overview.practice.length,groups.length);
    assert.equal(overview.practice.find(g=>g.module_id==='W03'&&g.group_id===lexical.group_id).answered,1);
    assert.ok(overview.practice.filter(g=>!(g.module_id==='W03'&&g.group_id===lexical.group_id)).every(g=>g.answered===0&&g.submitted>0));
    const attempts=await rpc('gep_teacher_attempts',s.student_id,5,0);
    assert.ok(attempts.some(a=>a.responses.some(r=>r.status==='unanswered'&&r.given==='')));
    await assert.rejects(rpc('gep_teacher_grade',JSON.stringify([{attempt_id:blank.attempt_id,question_id:Object.keys(mixed.answers)[0],status:'correct'}])),/not in your roster/);
    await db.exec('reset role');await db.exec(migration);
    await as('authenticated',teacher);
    assert.deepEqual(await rpc('gep_teacher_overview'),overview);
    await rpc('gep_teacher_remove',s.student_id,s.code,'assignment-progress',null,null,null,assignment);
    await as('anon');
    const reset=await state(mixed,assignment);
    assert.deepEqual(reset.feedback,{});
    await assert.rejects(submit(mixed,'write',{},assignment),/Learning progress was reset/);
    const retried=await submit(mixed,'write',{},assignment,randomUUID(),reset.progress_token);
    assert.equal(Object.keys(retried.feedback).length,Object.keys(mixed.answers).length);
    t.diagnostic('All '+groups.length+' writing groups and '+total+' group-question references in '+published.length+' published courses passed.');
  }finally{await db.close();}
});
