import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const teacher = '10000000-0000-4000-8000-000000000001';
const otherTeacher = '10000000-0000-4000-8000-000000000002';
const nonTeacher = '10000000-0000-4000-8000-000000000003';

test('Roster link retrieval preserves legacy access and progress and requires the owning teacher', async () => {
  const db = new PGlite();
  const migration = name => readFile(new URL('../supabase/' + name, import.meta.url), 'utf8');
  async function as(role, uid = '') {
    await db.exec('reset role; set role ' + role);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [uid]);
  }
  async function rpc(name, ...args) {
    const result = await db.query('select public.' + name + '(' + args.map((_, index) => '$' + (index + 1)).join(',') + ') as value', args);
    return result.rows[0].value;
  }
  const getLink = student => rpc('gep_teacher_student_link', student.student_id);
  const whoAmI = student => rpc('gep_me', student.code, student.key);
  const taskState = student => rpc('gep_state', student.code, student.key, 'M1', 'v1', '01', null);
  const save = (student, token = '') => rpc('gep_save_draft', student.code, student.key, 'M1', 'v1', '01', 'choice', null, '{"Q1":0}', token);

  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema auth to anon,authenticated;
      create function public.is_teacher() returns boolean language sql stable as
        $$ select auth.uid() in ('${teacher}'::uuid,'${otherTeacher}'::uuid) $$;
    `);
    await db.exec(await migration('01-grammar-platform.sql'));
    await db.exec(await migration('02-teacher-management.sql'));
    await db.exec(`
      insert into gep_private.releases values('M1','v1','Test','digest');
      insert into gep_private.groups values('M1','v1','01','示例','示例','lesson',1,1);
      insert into gep_private.questions values('M1','v1','01','Q1',1,'choice',
        '{"id":"Q1","type":"choice","options":["A","B"],"correct":0}');
    `);

    await as('authenticated', teacher);
    const legacy = await rpc('gep_teacher_issue_student', 'OLD', false);
    const invitation = await rpc('gep_teacher_class', false);
    await as('authenticated', otherTeacher);
    const unrelated = await rpc('gep_teacher_issue_student', 'OLD', false);
    await as('anon');
    await rpc('gep_submit', legacy.code, legacy.key, 'M1', 'v1', '01', 'choice', null, '{"Q1":0}', randomUUID(), '');
    const before = await taskState(legacy);
    assert.equal(before.feedback.Q1.status, 'correct');
    await db.exec('reset role');
    const migrate = await migration('03-roster-links.sql');
    await db.exec(migrate);

    await as('authenticated', teacher);
    const overview = await rpc('gep_teacher_overview');
    const link = await getLink(legacy);
    assert.match(link.key, /^[0-9a-f]{40}$/);
    assert.notEqual(link.key, legacy.key);
    assert.equal(link.student_id, legacy.student_id);
    assert.deepEqual(await getLink(legacy), link);
    assert.deepEqual(await rpc('gep_teacher_overview'), overview);
    assert.ok(!JSON.stringify(overview).includes(legacy.key));
    assert.ok(!JSON.stringify(overview).includes(link.key));
    assert.deepEqual(await taskState(link), before);
    await assert.rejects(getLink(unrelated), /not in your roster/);
    await assert.rejects(db.query('select * from gep_private.student_link_keys'), /permission denied/);

    await as('authenticated', otherTeacher);
    await assert.rejects(getLink(legacy), /not in your roster/);
    await as('authenticated', nonTeacher);
    await assert.rejects(getLink(legacy), /Teacher login required/);
    await as('anon');
    await assert.rejects(getLink(legacy), /permission denied/);
    assert.deepEqual(await whoAmI(link), await whoAmI(legacy));
    await assert.rejects(whoAmI({...link, key: '0'.repeat(40)}), /Invalid student access code/);
    await save(link);
    const selfRegistered = await rpc('gep_student_register', invitation.join_token, 'SELF');

    await db.exec('reset role');
    await db.exec(migrate);
    await as('authenticated', teacher);
    assert.deepEqual(await getLink(legacy), link);
    assert.deepEqual(await getLink(selfRegistered), selfRegistered);
    const newlyIssued = await rpc('gep_teacher_issue_student', 'NEW', false);
    assert.deepEqual(await getLink(newlyIssued), newlyIssued);
    await assert.rejects(rpc('gep_teacher_issue_student', 'OLD', false), /already exists/);
    await assert.rejects(rpc('gep_teacher_issue_student', 'OLD', null), /already exists/);
    assert.deepEqual(await getLink(legacy), link);
    assert.equal((await whoAmI(legacy)).student_id, legacy.student_id);
    await rpc('gep_teacher_remove', legacy.student_id, legacy.code, 'all-progress', null, null, null, null);
    await as('anon');
    await assert.rejects(save(link), /Learning progress was reset/);
    await save(link, (await taskState(link)).progress_token);

    await as('authenticated', teacher);
    const rotated = await rpc('gep_teacher_issue_student', legacy.code, true);
    assert.equal(rotated.student_id, legacy.student_id);
    assert.deepEqual(await getLink(legacy), rotated);
    await as('anon');
    await assert.rejects(whoAmI(legacy), /Invalid student access code/);
    await assert.rejects(whoAmI(link), /Invalid student access code/);
    assert.equal((await whoAmI(rotated)).student_id, legacy.student_id);
    assert.equal((await whoAmI(unrelated)).student_id, unrelated.student_id);

    await as('authenticated', teacher);
    await rpc('gep_teacher_remove', legacy.student_id, legacy.code, 'student', null, null, null, null);
    await assert.rejects(getLink(legacy), /not in your roster/);
    await as('anon');
    await assert.rejects(whoAmI(rotated), /Invalid student access code/);
    await db.exec('reset role');
    const credentials = await db.query('select student_id from gep_private.student_link_keys where student_id=$1', [legacy.student_id]);
    assert.equal(credentials.rows.length, 0);
  } finally {
    await db.close();
  }
});
