import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const read=p=>readFile(new URL('../supabase/'+p,import.meta.url),'utf8');
const owner='10000000-0000-4000-8000-000000000001';
const other='10000000-0000-4000-8000-000000000002';
const nonTeacher='10000000-0000-4000-8000-000000000003';

test('Teacher practice details reconcile progress, retain history, and respect exact group ownership',async()=>{
 const db=new PGlite();
 const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
 const rpc=(name,...args)=>scalar('select public.'+name+'('+args.map((_,index)=>'$'+(index+1)).join(',')+')',args);
 const as=async(role,uid='')=>{
   await db.exec('reset role; set role '+role);
   await scalar("select set_config('request.jwt.claim.sub',$1,false)",[uid]);
 };
 const details=(student,version='v1',...cursor)=>rpc('gep_teacher_practice_details',student.student_id,'M1',version,'G',...cursor);
 const submit=(student,kind,answers,version='v1',task=null)=>rpc('gep_submit',student.code,student.key,'M1',version,'G',kind,task,JSON.stringify(answers),randomUUID());
 const draft=(student,kind,answers)=>rpc('gep_save_draft',student.code,student.key,'M1','v1','G',kind,null,JSON.stringify(answers));

 try{
   await db.exec(`
     create role anon; create role authenticated; create schema auth;
     create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
     grant usage on schema auth to anon,authenticated;
     create function public.is_teacher() returns boolean language sql stable as $$ select auth.uid() in ('${owner}'::uuid,'${other}'::uuid) $$;
   `);
   await db.exec(await read('01-grammar-platform.sql'));
   await db.exec(await read('02-teacher-management.sql'));
   await db.exec(`
     insert into gep_private.releases values('M1','v1','Test','digest1'),('M1','v2','Test','digest2');
     insert into gep_private.groups select module_id,version,'G','G','Group','lesson',1,6 from gep_private.releases;
     insert into gep_private.questions
       select module_id,version,'G',q.id,q.pos,q.kind,q.payload
       from gep_private.releases cross join (values
        ('C1',1,'choice','{"type":"choice","prompt":"Choose","options":["A","B"],"correct":0}'::jsonb),
        ('C2',2,'choice','{"type":"choice","prompt":"Choose 2","options":["A","B"],"correct":1}'::jsonb),
        ('C3',3,'choice','{"type":"choice","prompt":"Choose 3","options":["A","B"],"correct":1}'::jsonb),
        ('W1',4,'write','{"type":"write","prompt":"Write","answer":"I am at home.","explanation":"Test explanation"}'::jsonb),
        ('W2',5,'write','{"type":"write","prompt":"Write 2","answer":"Hello!"}'::jsonb),
        ('W3',6,'write','{"type":"write","prompt":"Write 3","word_form_mode":"ordered-pair","answer":"x / y"}'::jsonb)
       ) q(id,pos,kind,payload);
   `);
   await as('authenticated',owner);
   const student=await rpc('gep_teacher_issue_student','ABC',false);
   const classmate=await rpc('gep_teacher_issue_student','XYZ',false);
   const task=(await rpc('gep_teacher_assign',[student.student_id],'M1','v1',['G'],null,'Task')).assignment_ids[0];
   await as('authenticated',other);
   const otherStudent=await rpc('gep_teacher_issue_student','ABC',false);
   await as('anon');
   for(let i=0;i<10;i++)await submit(student,'choice',{C1:i%2});
   await submit(student,'write',{W1:'A plausible answer',W3:'x / '});
   await draft(student,'choice',{C1:0,C2:1});
   await submit(student,'choice',{C3:1},'v1',task);
   await submit(student,'choice',{C3:1},'v2');
   await submit(classmate,'choice',{C3:1});
   await submit(otherStudent,'choice',{C3:1});
   await as('authenticated',owner);
   const before=await rpc('gep_teacher_overview');
   await db.exec('reset role');
   const migration=await read('04-practice-details.sql');
   await db.exec(migration);await db.exec(migration);
   await as('authenticated',owner);
   assert.deepEqual(await rpc('gep_teacher_overview'),before);
   const initial=await details(student);
   assert.deepEqual(initial.questions.map(q=>q.question_id),['C1','C2','C3','W1','W2','W3']);
   assert.equal(initial.questions[0].latest.status,'incorrect');
   assert.equal(initial.questions[0].draft.given,0);
   assert.equal(initial.questions[1].submitted,false);
   assert.equal(initial.questions[1].draft.filled,true);
   assert.equal(initial.questions[2].latest,null);
   assert.equal(initial.questions[3].latest.status,'needs_review');
   assert.equal(initial.questions[3].latest.explanation,'Test explanation');
   assert.equal(initial.questions[4].latest.status,'unanswered');
   assert.equal(initial.questions[5].latest.given,'x / ');
   assert.equal(initial.questions[5].answered,false);
   assert.equal(initial.questions[2].prompt.correct,undefined);
   const row=before.practice.find(p=>p.student_id===student.student_id&&p.version==='v1');
   assert.equal(initial.questions.filter(q=>q.submitted).length,row.submitted);
   assert.equal(initial.questions.filter(q=>q.answered).length,row.answered);
   assert.ok(initial.has_more);
   assert.equal(initial.attempts.length,10);
   const edge=initial.attempts.at(-1);
   const remaining=await details(student,'v1',edge.submitted_at,edge.id);
   assert.deepEqual(remaining.questions,[]);
   assert.equal(remaining.has_more,false);
   assert.equal(remaining.attempts.length,1);
   assert.ok(!initial.attempts.some(a=>a.id===remaining.attempts[0].id));
   const writeAttempt=initial.attempts.find(a=>a.kind==='write');
   await rpc('gep_teacher_grade',JSON.stringify([{attempt_id:writeAttempt.id,question_id:'W1',status:'partial',feedback:'Please revise.'}]));
   const corrected=(await details(student)).questions[3].latest;
   assert.equal(corrected.status,'partial');
   assert.equal(corrected.teacher_feedback,'Please revise.');
   assert.ok(corrected.graded_at);
   assert.equal((await details(student,'v2')).questions[2].latest.status,'correct');
   await assert.rejects(details(otherStudent),/not in your roster/);
   await as('authenticated',other);
   await assert.rejects(details(student),/not in your roster/);
   await as('authenticated',nonTeacher);
   await assert.rejects(details(student),/Teacher login required/);
   await as('anon');
   await assert.rejects(details(student),/permission denied/);
 }finally{await db.close();}
});
