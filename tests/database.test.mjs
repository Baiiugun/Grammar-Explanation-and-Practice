import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, access} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {randomUUID} from 'node:crypto';

const teacher1='10000000-0000-4000-8000-000000000001';
const teacher2='10000000-0000-4000-8000-000000000002';
const other='10000000-0000-4000-8000-000000000003';
const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const schema=await read('../supabase/01-grammar-platform.sql');

test('Isolated database, teacher access, student codes, drafts, idempotent submissions, assignments and grading',async()=>{
 const db=new PGlite();
 const q=async(sql,params=[])=>db.query(sql,params);
 const select=async(sql,params=[])=>Object.values((await q(sql,params)).rows[0])[0];
 const rpc=async(name,...args)=>select('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as result',args);
 const as=async(role,uid='')=>{await db.exec('reset role; set role '+role);await q("select set_config('request.jwt.claim.sub',$1,false)",[uid]);};
 try{
  await db.exec(`
   create role anon; create role authenticated; create schema auth;
   create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
   grant usage on schema auth to anon,authenticated;
   create function public.is_teacher() returns boolean language sql stable as $$ select auth.uid() in ('${teacher1}'::uuid,'${teacher2}'::uuid) $$;
   grant execute on function public.is_teacher() to authenticated;
   create table public.existing_vocabulary(id int primary key, note text);
   insert into public.existing_vocabulary values (1,'existing data');
  `);
  await db.exec(schema);
  await db.exec(schema);
  await db.exec(`
   insert into gep_private.releases values('TEST','v1','Test','digest');
   insert into gep_private.groups values('TEST','v1','01','课堂精练 01','时态示例','lesson',1,2);
   insert into gep_private.questions values
    ('TEST','v1','01','Q1',1,'choice','{"id":"Q1","type":"choice","prompt":"选完整谓语。","english":"She ___ here.","options":["works","work","worked"],"correct":0,"explanation":"一般现在三单。","source":"fixture"}'),
    ('TEST','v1','01','Q2',2,'write','{"id":"Q2","type":"write","prompt":"她在这里工作。","words":["she","work","here"],"answer":"She works here.","variants":[],"target":"works","explanation":"单数主语。","source":"fixture"}');
  `);
  // If the actual private content package has been generated locally, check
  // its seed against the release metadata and run it twice for idempotence.
  try{
   await access(new URL('../部署-老师执行/02-S04-题库.sql',import.meta.url));
   const seed=await read('../部署-老师执行/02-S04-题库.sql');await db.exec(seed);await db.exec(seed);
   const metadata=JSON.parse(await read('../部署-老师执行/S04-发布核对.json'));
   assert.equal(Number(await select('select count(*) from gep_private.questions where module_id=$1 and version=$2',[metadata.module_id,metadata.version])),metadata.questions);
  }catch(e){if(e.code!=='ENOENT')throw e;}
  assert.equal(await select('select note from public.existing_vocabulary where id=1'),'existing data');

  await as('anon');
  assert.equal(await rpc('gep_release_status','TEST','v1','digest'),true);
  assert.equal(await rpc('gep_release_status','TEST','v1','wrong'),false);
  await assert.rejects(q('select * from gep_private.questions'),/permission denied/);
  await assert.rejects(q('select * from gep_private.student_links'),/permission denied/);
  await assert.rejects(rpc('gep_teacher_overview'),/permission denied/);
  await as('authenticated',other);
  await assert.rejects(rpc('gep_teacher_overview'),/Teacher login required/);
  await as('authenticated',teacher1);
  const invitation=await rpc('gep_teacher_class',false);
  assert.equal(invitation.join_token.length,40);
  assert.equal((await rpc('gep_me','','')).role,'teacher');
  await as('anon');
  const a=await rpc('gep_student_register',invitation.join_token,'HZY');
  const b=await rpc('gep_student_register',invitation.join_token,'ABC');
  assert.equal(a.code,'HZY');assert.equal(a.key.length,40);
  await assert.rejects(rpc('gep_student_register',invitation.join_token,'HZY'),/already registered/);
  await assert.rejects(rpc('gep_me','HZY',b.key),/Invalid student access code/);
  assert.equal((await rpc('gep_me','HZY',a.key)).role,'student');
  const initial=await rpc('gep_state','HZY',a.key,'TEST','v1','01',null);
  assert.deepEqual(initial.feedback,{});
  await as('authenticated',teacher1);
  const assignment=await rpc('gep_teacher_assign',[a.student_id],'TEST','v1',['01'],null,'课堂回练');
  const id=assignment.assignment_ids[0];
  await as('anon');
  assert.equal((await rpc('gep_student_tasks','HZY',a.key))[0].status,'not_started');
  assert.deepEqual(await rpc('gep_student_tasks','ABC',b.key),[]);
  await assert.rejects(rpc('gep_state','ABC',b.key,'TEST','v1','01',id),/Assignment unavailable/);
  await assert.rejects(rpc('gep_save_draft','HZY',a.key,'TEST','v1','01','choice',id,JSON.stringify({Q1:99})),/out of range/);
  await rpc('gep_save_draft','HZY',a.key,'TEST','v1','01','choice',id,JSON.stringify({Q1:0}));
  const tasksDraft=await rpc('gep_student_tasks','HZY',a.key);
  assert.equal(tasksDraft[0].status,'in_progress');assert.equal(tasksDraft[0].answered,1);assert.equal(tasksDraft[0].submitted,0);
  const request=randomUUID();
  const submit=await rpc('gep_submit','HZY',a.key,'TEST','v1','01','choice',id,JSON.stringify({Q1:0}),request);
  assert.equal(submit.feedback.Q1.status,'correct');
  assert.equal(submit.feedback.Q1.correct,0);
  const repeat=await rpc('gep_submit','HZY',a.key,'TEST','v1','01','choice',id,JSON.stringify({Q1:0}),request);
  assert.equal(repeat.attempt_id,submit.attempt_id);
  await assert.rejects(rpc('gep_submit','HZY',a.key,'TEST','v1','01','choice',id,JSON.stringify({Q1:1}),request),/reused/);
  const written=await rpc('gep_submit','HZY',a.key,'TEST','v1','01','write',id,JSON.stringify({Q2:'She work here.'}),randomUUID());
  assert.equal(written.feedback.Q2.status,'needs_review');
  const tasksDone=await rpc('gep_student_tasks','HZY',a.key);
  assert.equal(tasksDone[0].status,'completed');assert.equal(tasksDone[0].submitted,2);
  await as('authenticated',teacher2);
  assert.deepEqual((await rpc('gep_teacher_overview')).students,[]);
  await assert.rejects(rpc('gep_teacher_attempts',a.student_id,10,0),/not in your roster/);
  await assert.rejects(rpc('gep_teacher_grade',JSON.stringify([{attempt_id:written.attempt_id,question_id:'Q2',status:'correct'}])),/not in your roster/);
  await as('authenticated',teacher1);
  const o=await rpc('gep_teacher_overview');
  assert.equal(o.students.length,2);assert.equal(o.assignments[0].status,'completed');
  const attempts=await rpc('gep_teacher_attempts',a.student_id,10,0);
  assert.equal(attempts.length,2);
  assert.equal((await rpc('gep_teacher_grade',JSON.stringify([{attempt_id:written.attempt_id,question_id:'Q2',status:'partial',feedback:'检查三单'}]))).graded,1);
  // Teacher can try a writing question, without becoming a student.
  const trial=await rpc('gep_submit','','','TEST','v1','01','write',null,JSON.stringify({Q2:'She works here.'}),randomUUID());
  assert.equal(trial.feedback.Q2.status,'correct');
  assert.equal((await rpc('gep_teacher_attempts',null,10,0)).length,2);
  await as('anon');
  const state=await rpc('gep_state','HZY',a.key,'TEST','v1','01',id);
  assert.equal(state.feedback.Q2.status,'partial');assert.equal(state.feedback.Q2.teacher_feedback,'检查三单');
  await assert.rejects(rpc('gep_state','HZY',b.key,'TEST','v1','01',id),/Invalid student access code/);
  await assert.rejects(rpc('gep_teacher_student_links',[a.student_id],false),/permission denied/);

  // Reinstall over a populated database, then issue links for the existing roster.
  await db.exec('reset role');
  await db.exec(schema);
  await as('authenticated',teacher2);
  await assert.rejects(rpc('gep_teacher_student_links',[a.student_id],false),/not in your roster/);
  await as('authenticated',teacher1);
  const links=await rpc('gep_teacher_student_links',[a.student_id,b.student_id],false);
  const [personal,copy]=[links.find(link=>link.student_id===a.student_id),(await rpc('gep_teacher_student_links',[a.student_id],false))[0]];
  const otherLink=links.find(link=>link.student_id===b.student_id);
  assert.equal(links.length,2);
  await as('anon');
  for(const link of [personal,copy]){
   assert.equal((await rpc('gep_me','',link.token)).student_id,a.student_id);
   assert.equal((await rpc('gep_student_tasks','',link.token))[0].status,'completed');
  }
  assert.deepEqual(await rpc('gep_student_tasks','',otherLink.token),[]);
  assert.equal((await rpc('gep_me','HZY',a.key)).student_id,a.student_id);
  await as('authenticated',teacher1);
  const [replacement]=await rpc('gep_teacher_student_links',[a.student_id],true);
  await as('anon');
  await assert.rejects(rpc('gep_me','',personal.token),/Invalid student access code/);
  await assert.rejects(rpc('gep_me','',copy.token),/Invalid student access code/);
  await assert.rejects(rpc('gep_me','HZY',a.key),/Invalid student access code/);
  assert.equal((await rpc('gep_me','',otherLink.token)).student_id,b.student_id);
  assert.equal((await rpc('gep_student_tasks','',replacement.token))[0].submitted,2);
  await as('authenticated',teacher1);
  const issued=await rpc('gep_teacher_issue_student','HZY',true);
  await as('anon');
  await assert.rejects(rpc('gep_me','',replacement.token),/Invalid student access code/);
  assert.equal((await rpc('gep_student_tasks','HZY',issued.key))[0].status,'completed');
 }finally{await db.close();}
});
