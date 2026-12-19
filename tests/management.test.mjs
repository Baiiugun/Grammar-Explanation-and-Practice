import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const teacher1='10000000-0000-4000-8000-000000000001';
const teacher2='10000000-0000-4000-8000-000000000002';
const other='10000000-0000-4000-8000-000000000003';

test('Teacher removal is scoped, preserves unrelated progress, and rejects stale student writes',async()=>{
 const db=new PGlite();
 const q=(sql,args=[])=>db.query(sql,args);
 const scalar=async(sql,args=[])=>Object.values((await q(sql,args)).rows[0])[0];
 const rpc=(name,...args)=>scalar('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args);
 const as=async(role,uid='')=>{await db.exec('reset role; set role '+role);await q("select set_config('request.jwt.claim.sub',$1,false)",[uid]);};
 const params=(s,m='M1',assignment=null)=>[s.code,s.key,m,'v1','01',assignment];
 const readState=(s,m='M1',assignment=null)=>rpc('gep_state',...params(s,m,assignment));
 const submit=(s,m='M1',assignment=null,token=undefined)=>{
   const [code,key,module,version,group,task]=params(s,m,assignment);
   const args=[code,key,module,version,group,'choice',task,JSON.stringify({Q1:0}),randomUUID()];
   return token===undefined?rpc('gep_submit',...args):rpc('gep_submit',...args,token);
 };
 const draft=(s,m='M1',assignment=null,token=undefined)=>{
   const [code,key,module,version,group,task]=params(s,m,assignment);
   const args=[code,key,module,version,group,'write',task,JSON.stringify({Q2:'I am at home.'})];
   return token===undefined?rpc('gep_save_draft',...args):rpc('gep_save_draft',...args,token);
 };
 const remove=(s,scope,{module=null,version=null,group=null,assignment=null,code=s.code}={})=>
   rpc('gep_teacher_remove',s.student_id,code,scope,module,version,group,assignment);
 try{
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to anon,authenticated;
    create function public.is_teacher() returns boolean language sql stable as $$ select auth.uid() in ('${teacher1}'::uuid,'${teacher2}'::uuid) $$;
    grant execute on function public.is_teacher() to authenticated;
    create table public.existing_vocabulary(id int primary key);insert into public.existing_vocabulary values(1);
  `);
  await db.exec(await read('../supabase/01-grammar-platform.sql'));
  await db.exec(`
    insert into gep_private.releases values('M1','v1','Test 1','digest1'),('M2','v1','Test 2','digest2');
    insert into gep_private.groups select module_id,version,'01','课堂精练 01','示例','lesson',1,2 from gep_private.releases;
    insert into gep_private.questions select module_id,version,'01','Q1',1,'choice','{"id":"Q1","type":"choice","prompt":"Choose","options":["A","B"],"correct":0}' from gep_private.releases;
    insert into gep_private.questions select module_id,version,'01','Q2',2,'write','{"id":"Q2","type":"write","prompt":"Write","words":["I","be"],"answer":"I am at home.","variants":[]}' from gep_private.releases;
  `);
  await as('authenticated',teacher1);
  const a=await rpc('gep_teacher_issue_student','AAA',false),b=await rpc('gep_teacher_issue_student','BBB',false);
  const assignment=(await rpc('gep_teacher_assign',[a.student_id],'M1','v1',['01'],null,'Task 1')).assignment_ids[0];
  const retained=(await rpc('gep_teacher_assign',[a.student_id],'M2','v1',['01'],null,'Task 2')).assignment_ids[0];
  await rpc('gep_submit','','','M1','v1','01','choice',null,JSON.stringify({Q1:0}),randomUUID());
  await as('authenticated',teacher2);
  const c=await rpc('gep_teacher_issue_student','AAA',false); // Same initials, different teacher.
  await as('anon');
  for(const [student,m,task] of [[a,'M1',null],[a,'M1',assignment],[a,'M2',null],[a,'M2',retained],[b,'M1',null],[c,'M1',null]]){
    await submit(student,m,task);await draft(student,m,task);
  }
  await as('authenticated',teacher1);
  const before=await rpc('gep_teacher_overview');
  await db.exec('reset role');
  const migration=await read('../supabase/02-teacher-management.sql');
  await db.exec(migration);await db.exec(migration);
  await as('authenticated',teacher1);
  assert.deepEqual(await rpc('gep_teacher_overview'),before,'migration preserves real rows');
  await assert.rejects(remove(a,'student',{code:'BBB'}),/confirmation does not match/);
  await assert.rejects(remove(a,'practice'),/Unknown practice group/);
  await assert.rejects(remove(a,'all-progress',{module:'M1'}),/Invalid removal scope/);
  await as('authenticated',teacher2);
  await assert.rejects(remove(a,'student'),/not in your roster/);
  await as('authenticated',other);
  await assert.rejects(remove(a,'student'),/Teacher login required/);
  await as('anon');
  assert.equal(await rpc('gep_management_status'),true);
  await assert.rejects(remove(a,'student'),/permission denied/);
  await assert.rejects(q('select * from gep_private.progress_resets'),/permission denied/);
  await assert.rejects(q("select gep_private.progress_token($1,'M1','v1','01',null)",[a.student_id]),/permission denied/);
  const old=(await readState(a)).progress_token;assert.equal(old,'');
  await as('authenticated',teacher1);
  const p=await remove(a,'practice',{module:'M1',version:'v1',group:'01'});
  assert.deepEqual([p.attempts,p.drafts,p.responses,p.assignments],[1,2,1,0]);
  await as('anon');
  const reset=await readState(a);assert.ok(reset.progress_token);assert.deepEqual(reset.drafts,{});assert.deepEqual(reset.feedback,{});
  assert.equal((await readState(a,'M1',assignment)).feedback.Q1.status,'correct');
  assert.equal((await readState(a,'M2')).feedback.Q1.status,'correct');
  assert.equal((await readState(b)).feedback.Q1.status,'correct');
  assert.equal((await readState(c)).feedback.Q1.status,'correct');
  await assert.rejects(submit(a,'M1',null,old),/Learning progress was reset/);
  await assert.rejects(draft(a),/Learning progress was reset/); // Unmodified clients cannot resurrect it.
  await submit(a,'M1',null,reset.progress_token);
  const assignmentToken=(await readState(a,'M1',assignment)).progress_token;
  await as('authenticated',teacher1);
  await remove(a,'assignment-progress',{assignment});
  await as('anon');
  let task=(await rpc('gep_student_tasks',a.code,a.key)).find(t=>t.id===assignment);
  assert.equal(task.status,'not_started');
  await assert.rejects(submit(a,'M1',assignment,assignmentToken),/Learning progress was reset/);
  const freshTask=await readState(a,'M1',assignment);await draft(a,'M1',assignment,freshTask.progress_token);
  await as('authenticated',teacher1);
  await remove(a,'assignment',{assignment});
  await as('anon');
  await assert.rejects(readState(a,'M1',assignment),/Assignment unavailable/);
  assert.ok((await rpc('gep_student_tasks',a.code,a.key)).some(t=>t.id===retained));
  const oldOther=(await readState(a,'M2')).progress_token;
  await as('authenticated',teacher1);
  const all=await remove(a,'all-progress');
  assert.equal(all.student_removed,false);assert.equal(all.assignments,0);
  const students=(await rpc('gep_teacher_overview')).students;
  assert.equal(students.find(s=>s.id===a.student_id).submissions,0);
  assert.equal(students.find(s=>s.id===b.student_id).submissions,1);
  await as('anon');
  assert.equal((await rpc('gep_student_tasks',a.code,a.key))[0].status,'not_started');
  await assert.rejects(submit(a,'M2',null,oldOther),/Learning progress was reset/);
  await submit(a,'M2',null,(await readState(a,'M2')).progress_token);
  await as('authenticated',teacher1);
  const gone=await remove(a,'student');assert.equal(gone.student_removed,true);assert.equal(gone.assignments,1);
  assert.deepEqual((await rpc('gep_teacher_overview')).students.map(s=>s.code),['BBB']);
  await as('anon');
  await assert.rejects(rpc('gep_me',a.code,a.key),/Invalid student access code/);
  assert.equal((await readState(b)).feedback.Q1.status,'correct');
  assert.equal((await readState(c)).feedback.Q1.status,'correct');
  await as('authenticated',teacher1);
  const replaced=await rpc('gep_teacher_issue_student','AAA',false);
  assert.notEqual(replaced.student_id,a.student_id);
  await db.exec('reset role');
  assert.equal(Number(await scalar('select count(*) from gep_private.attempts where student_id is null')),1);
  assert.equal(Number(await scalar('select count(*) from gep_private.progress_resets where student_id=$1',[a.student_id])),0);
  assert.equal(Number(await scalar('select count(*) from gep_private.questions')),4);
  assert.equal(Number(await scalar('select count(*) from public.existing_vocabulary')),1);
 }finally{await db.close();}
});
