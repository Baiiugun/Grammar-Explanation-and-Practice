-- Grammar Explanation and Practice: roster, progress removal and blank writing submissions.
-- Apply once after 01-grammar-platform.sql on the existing project.
-- Installing this migration does not remove any existing learning data.
begin;

-- A skipped writing question has a submission and reference feedback, but no answer.
alter table gep_private.responses drop constraint if exists responses_auto_status_check;
alter table gep_private.responses add constraint responses_auto_status_check
  check (auto_status in ('correct','incorrect','needs_review','unanswered'));

create table if not exists gep_private.progress_resets (
  student_id uuid not null references gep_private.students on delete cascade,
  scope text not null,
  token uuid not null default gen_random_uuid(),
  primary key (student_id,scope)
);
alter table gep_private.progress_resets enable row level security;
revoke all on gep_private.progress_resets from public, anon, authenticated;

create or replace function gep_private.progress_scope(p_module text,p_version text,p_group text,p_assignment uuid)
returns text language sql immutable set search_path = '' as $$
  select case when p_assignment is not null then 'task:'||p_assignment::text
    else 'practice:'||jsonb_build_array(p_module,p_version,p_group)::text end
$$;

-- Both global and individual resets invalidate stale drafts and submissions.
create or replace function gep_private.progress_token(p_student uuid,p_module text,p_version text,p_group text,p_assignment uuid)
returns text language sql stable security definer set search_path = '' as $$
  select concat_ws(':',
    (select r.token::text from gep_private.progress_resets r where r.student_id=p_student and r.scope='all'),
    (select r.token::text from gep_private.progress_resets r where r.student_id=p_student
      and r.scope=gep_private.progress_scope(p_module,p_version,p_group,p_assignment)))
$$;

create or replace function gep_private.check_progress_token(p_student uuid,p_teacher uuid,p_key text,p_module text,p_version text,p_group text,p_assignment uuid,p_progress_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_student is null then return; end if;
  -- Share the student row lock with teacher removals and recheck credentials
  -- after waiting, so a concurrent submission cannot recreate deleted data.
  perform 1 from gep_private.students s where s.id=p_student and s.teacher_id=p_teacher
    and s.active and s.secret_hash=gep_private.hash_token(p_key) for update;
  if not found then raise exception 'Invalid student access code' using errcode='42501'; end if;
  if coalesce(p_progress_token,'') is distinct from gep_private.progress_token(p_student,p_module,p_version,p_group,p_assignment) then
    raise exception 'Learning progress was reset; reload your exercise';
  end if;
end $$;

create or replace function gep_private.validate_answers(p_module text,p_version text,p_group text,p_kind text,p_answers jsonb)
returns void language plpgsql stable security definer set search_path = '' as $$
declare v record;
begin
  if p_answers is null or jsonb_typeof(p_answers)<>'object' then raise exception 'Answers must be an object'; end if;
  for v in
    select e.key,e.value,q.payload,q.kind
    from jsonb_each(p_answers) e
    left join gep_private.questions q on q.module_id=p_module and q.version=p_version and q.group_id=p_group and q.question_id=e.key
  loop
    if v.payload is null or v.kind<>p_kind then raise exception 'Invalid question in this group: %',v.key; end if;
    if p_kind='choice' then
      if jsonb_typeof(v.value)<>'number' or (v.value#>>'{}') !~ '^[0-9]{1,3}$' then raise exception 'Choice answer must be an option index'; end if;
      if (v.value#>>'{}')::integer>=jsonb_array_length(v.payload->'options') then raise exception 'Choice answer out of range'; end if;
    elsif jsonb_typeof(v.value)<>'string' or char_length(btrim(v.value#>>'{}'))>2000 then
      raise exception 'Written answer must be a string of at most 2000 characters';
    end if;
  end loop;
end $$;

-- Progress counts complete inputs. For two-field spelling, both fields must be filled.
create or replace function gep_private.answer_filled(p_payload jsonb,p_given jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(case
    when p_payload->>'type'='choice' then jsonb_typeof(p_given)='number'
    when p_payload->>'word_form_mode' in ('ordered-pair','degree-pair') then
      split_part(p_given#>>'{}','/',1) ~ '[^[:space:]]' and split_part(p_given#>>'{}','/',2) ~ '[^[:space:]]'
    else (p_given#>>'{}') ~ '[^[:space:]]' end,false)
$$;

create or replace function gep_private.save_draft(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb,p_progress_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  select * into a from gep_private.actor(p_code,p_key);
  perform gep_private.check_progress_token(a.student_id,a.teacher_id,p_key,p_module,p_version,p_group,p_assignment,p_progress_token);
  perform gep_private.group_context(a.actor_key,a.student_id,p_assignment,p_module,p_version,p_group,p_kind);
  perform gep_private.validate_answers(p_module,p_version,p_group,p_kind,p_answers);
  insert into gep_private.drafts(actor_key,teacher_id,student_id,module_id,version,group_id,assignment_id,scope,kind,answers)
    values(a.actor_key,a.teacher_id,a.student_id,p_module,p_version,p_group,p_assignment,coalesce(p_assignment::text,'practice'),p_kind,p_answers)
    on conflict(actor_key,module_id,version,group_id,scope,kind)
    do update set answers=excluded.answers,updated_at=now();
  if a.student_id is not null then update gep_private.students set last_activity_at=now() where id=a.student_id; end if;
  return jsonb_build_object('saved',true);
end $$;
-- The original signature remains available for clients in unreset scopes.
create or replace function gep_private.save_draft(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb)
returns jsonb language sql security definer set search_path = '' as $$
  select gep_private.save_draft(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers,'')
$$;

create or replace function gep_private.submit(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb,p_request_id uuid,p_progress_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a record; v_id uuid; v_existing gep_private.attempts%rowtype; v record;
begin
  select * into a from gep_private.actor(p_code,p_key);
  perform gep_private.check_progress_token(a.student_id,a.teacher_id,p_key,p_module,p_version,p_group,p_assignment,p_progress_token);
  perform gep_private.group_context(a.actor_key,a.student_id,p_assignment,p_module,p_version,p_group,p_kind);
  perform gep_private.validate_answers(p_module,p_version,p_group,p_kind,p_answers);
  if p_request_id is null then raise exception 'Submission request ID is required'; end if;
  if p_kind='choice' and p_answers='{}'::jsonb then raise exception 'Submit at least one answer'; end if;
  insert into gep_private.attempts(actor_key,teacher_id,student_id,module_id,version,group_id,assignment_id,kind,request_id,answers)
    values(a.actor_key,a.teacher_id,a.student_id,p_module,p_version,p_group,p_assignment,p_kind,p_request_id,p_answers)
    on conflict(actor_key,request_id) do nothing returning id into v_id;
  if v_id is null then
    select * into v_existing from gep_private.attempts x where x.actor_key=a.actor_key and x.request_id=p_request_id;
    if v_existing.module_id<>p_module or v_existing.version<>p_version or v_existing.group_id<>p_group or v_existing.kind<>p_kind
       or v_existing.assignment_id is distinct from p_assignment or v_existing.answers<>p_answers then
      raise exception 'Submission request ID was reused with different answers';
    end if;
    return gep_private.attempt_feedback(v_existing.id);
  end if;
  for v in
    select q.question_id,coalesce(p_answers->q.question_id,to_jsonb(''::text)) as given,q.payload
    from gep_private.questions q
    where q.module_id=p_module and q.version=p_version and q.group_id=p_group and q.kind=p_kind
      and (p_kind='write' or p_answers ? q.question_id)
  loop
    insert into gep_private.responses(attempt_id,question_id,given,auto_status)
      values(v_id,v.question_id,v.given,
        case when p_kind='write' and (v.given#>>'{}') !~ '[^[:space:]]' then 'unanswered'
          else gep_private.auto_status(v.payload,v.given) end);
  end loop;
  perform gep_private.save_draft(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers,p_progress_token);
  return gep_private.attempt_feedback(v_id);
end $$;
create or replace function gep_private.submit(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb,p_request_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select gep_private.submit(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers,p_request_id,'')
$$;

create or replace function gep_private.state(p_code text,p_key text,p_module text,p_version text,p_group text,p_assignment uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a record; drafts jsonb; latest jsonb;
begin
  select * into a from gep_private.actor(p_code,p_key);
  if not exists(select 1 from gep_private.groups g where g.module_id=p_module and g.version=p_version and g.group_id=p_group) then raise exception 'Unknown practice group'; end if;
  if p_assignment is not null and not exists(select 1 from gep_private.assignments x where x.id=p_assignment and x.student_id=a.student_id and x.module_id=p_module and x.version=p_version and x.group_id=p_group) then raise exception 'Assignment unavailable' using errcode='42501'; end if;
  select coalesce(jsonb_object_agg(d.kind,d.answers),'{}'::jsonb) into drafts from gep_private.drafts d
    where d.actor_key=a.actor_key and d.module_id=p_module and d.version=p_version and d.group_id=p_group and d.assignment_id is not distinct from p_assignment;
  select coalesce(jsonb_object_agg(z.question_id,gep_private.feedback(z.payload,z.given,z.auto_status,z.teacher_status,z.teacher_feedback)),'{}'::jsonb) into latest
    from (select distinct on (r.question_id) r.question_id,r.given,r.auto_status,r.teacher_status,r.teacher_feedback,q.payload
      from gep_private.attempts x join gep_private.responses r on r.attempt_id=x.id
      join gep_private.questions q on q.module_id=x.module_id and q.version=x.version and q.group_id=x.group_id and q.question_id=r.question_id
      where x.actor_key=a.actor_key and x.module_id=p_module and x.version=p_version and x.group_id=p_group and x.assignment_id is not distinct from p_assignment
      order by r.question_id,x.submitted_at desc,x.id desc) z;
  return jsonb_build_object('drafts',drafts,'feedback',latest,
    'progress_token',gep_private.progress_token(a.student_id,p_module,p_version,p_group,p_assignment));
end $$;

create or replace function gep_private.assignment_details(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',a.id,'student_id',a.student_id,'code',s.code,'module_id',a.module_id,'version',a.version,'group_id',a.group_id,'label',g.label,
    'title',a.title,'group_title',g.title,'kind',g.kind,'created_at',a.created_at,'due_at',a.due_at,'total',g.question_count,
    'submitted',p.submitted,'answered',p.answered,'last_submitted_at',p.last_submitted_at,
    'status',case when p.submitted=g.question_count then 'completed' when p.submitted>0 or p.answered>0 then 'in_progress' else 'not_started' end
  )
  from gep_private.assignments a
  join gep_private.students s on s.id=a.student_id
  join gep_private.groups g on g.module_id=a.module_id and g.version=a.version and g.group_id=a.group_id
  cross join lateral (
    select
      (select count(distinct r.question_id) from gep_private.attempts x join gep_private.responses r on r.attempt_id=x.id where x.assignment_id=a.id)::integer as submitted,
      (select count(distinct z.qid) from (
         select r.question_id qid from gep_private.attempts x join gep_private.responses r on r.attempt_id=x.id
         join gep_private.questions q on q.module_id=x.module_id and q.version=x.version and q.group_id=x.group_id and q.question_id=r.question_id
         where x.assignment_id=a.id and gep_private.answer_filled(q.payload,r.given)
         union
         select e.key from gep_private.drafts d cross join lateral jsonb_each(d.answers) e
         join gep_private.questions q on q.module_id=d.module_id and q.version=d.version and q.group_id=d.group_id and q.question_id=e.key
         where d.assignment_id=a.id and gep_private.answer_filled(q.payload,e.value)
       ) z)::integer as answered,
      (select max(x.submitted_at) from gep_private.attempts x where x.assignment_id=a.id) as last_submitted_at
  ) p
  where a.id=p_id
$$;

create or replace function gep_private.teacher_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher();
begin
  return jsonb_build_object(
    'students',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'code',s.code,'active',s.active,'created_at',s.created_at,'last_activity_at',s.last_activity_at,
      'submissions',(select count(*) from gep_private.attempts a where a.student_id=s.id),
      'pending_writes',(select count(*) from gep_private.responses r join gep_private.attempts a on a.id=r.attempt_id where a.student_id=s.id and a.kind='write' and coalesce(r.teacher_status,r.auto_status)='needs_review')
    ) order by s.code) from gep_private.students s where s.teacher_id=uid),'[]'::jsonb),
    'assignments',coalesce((select jsonb_agg(gep_private.assignment_details(a.id) order by a.created_at desc) from gep_private.assignments a where a.teacher_id=uid),'[]'::jsonb),
    'practice',coalesce((select jsonb_agg(to_jsonb(p) order by p.last_activity desc) from (
      select v.student_id,s.code,v.module_id,v.version,v.group_id,g.label,g.title,g.question_count as total,
        count(distinct v.question_id) filter(where v.is_answered)::integer answered,
        count(distinct v.question_id) filter(where v.is_submitted)::integer submitted,
        max(v.updated_at) as last_activity
      from (
        select a.student_id,a.module_id,a.version,a.group_id,r.question_id,a.submitted_at as updated_at,true as is_submitted,
          gep_private.answer_filled(q.payload,r.given) as is_answered
          from gep_private.attempts a join gep_private.responses r on r.attempt_id=a.id
          join gep_private.questions q on q.module_id=a.module_id and q.version=a.version and q.group_id=a.group_id and q.question_id=r.question_id
          where a.teacher_id=uid and a.student_id is not null and a.assignment_id is null
        union all
        select d.student_id,d.module_id,d.version,d.group_id,e.key,d.updated_at,false,gep_private.answer_filled(q.payload,e.value)
          from gep_private.drafts d cross join lateral jsonb_each(d.answers) e
          join gep_private.questions q on q.module_id=d.module_id and q.version=d.version and q.group_id=d.group_id and q.question_id=e.key
          where d.teacher_id=uid and d.student_id is not null and d.assignment_id is null
      ) v join gep_private.students s on s.id=v.student_id
      join gep_private.groups g on g.module_id=v.module_id and g.version=v.version and g.group_id=v.group_id
      group by v.student_id,s.code,v.module_id,v.version,v.group_id,g.label,g.title,g.question_count
    ) p),'[]'::jsonb)
  );
end $$;

create or replace function gep_private.teacher_grade(p_reviews jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher(); v jsonb; n integer:=0; v_status text; v_note text;
begin
  if jsonb_typeof(p_reviews)<>'array' or coalesce(jsonb_array_length(p_reviews),0)=0 or jsonb_array_length(p_reviews)>1000 then raise exception 'Select one or more writing answers'; end if;
  for v in select value from jsonb_array_elements(p_reviews)
  loop
    v_status:=v->>'status';v_note:=v->>'feedback';
    if v_status is null or v_status not in ('correct','incorrect','partial','needs_review') or char_length(coalesce(v_note,''))>2000 then raise exception 'Invalid grade or teacher feedback'; end if;
    update gep_private.responses r set teacher_status=v_status,teacher_feedback=nullif(btrim(coalesce(v_note,'')),''),graded_at=now(),graded_by=uid
    from gep_private.attempts a
      where r.attempt_id=(v->>'attempt_id')::uuid and r.question_id=v->>'question_id'
        and r.auto_status<>'unanswered' and a.id=r.attempt_id and a.kind='write' and a.teacher_id=uid and a.student_id is not null;
    if not found then raise exception 'Writing answer is not in your roster' using errcode='42501'; end if;
    n:=n+1;
  end loop;
  return jsonb_build_object('graded',n);
end $$;

-- Destructive operations require a teacher owning the student and the exact
-- confirmed initials. Each operation has an explicit, independently checked scope.
create or replace function gep_private.teacher_remove(p_student uuid,p_confirmation text,p_scope text,p_module text,p_version text,p_group text,p_assignment uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher(); v_code text; v_scope text;
  v_all boolean:=p_scope in ('student','all-progress');
  v_responses bigint:=0; v_attempts bigint:=0; v_drafts bigint:=0; v_assignments bigint:=0;
begin
  if p_scope is null or p_scope not in ('student','all-progress','practice','assignment-progress','assignment') then
    raise exception 'Invalid removal scope';
  end if;
  select s.code into v_code from gep_private.students s where s.id=p_student and s.teacher_id=uid for update;
  if not found then raise exception 'Student is not in your roster' using errcode='42501'; end if;
  if upper(btrim(coalesce(p_confirmation,'')))<>v_code then raise exception 'Student confirmation does not match'; end if;
  if v_all then
    if p_module is not null or p_version is not null or p_group is not null or p_assignment is not null then raise exception 'Invalid removal scope'; end if;
    v_scope:='all';
  elsif p_scope='practice' then
    if p_assignment is not null or not exists(select 1 from gep_private.groups g
      where g.module_id=p_module and g.version=p_version and g.group_id=p_group) then
      raise exception 'Unknown practice group for removal';
    end if;
    v_scope:=gep_private.progress_scope(p_module,p_version,p_group,null);
  else
    if p_module is not null or p_version is not null or p_group is not null then raise exception 'Invalid removal scope'; end if;
    if not exists(select 1 from gep_private.assignments a where a.id=p_assignment and a.student_id=p_student and a.teacher_id=uid) then
      raise exception 'Assignment is not in your roster' using errcode='42501';
    end if;
    v_scope:=gep_private.progress_scope(null,null,null,p_assignment);
  end if;

  delete from gep_private.responses r using gep_private.attempts a
    where r.attempt_id=a.id and a.teacher_id=uid and a.student_id=p_student
      and (v_all or (p_scope in ('assignment-progress','assignment') and a.assignment_id=p_assignment)
        or (p_scope='practice' and a.assignment_id is null and a.module_id=p_module and a.version=p_version and a.group_id=p_group));
  get diagnostics v_responses=row_count;
  delete from gep_private.attempts a where a.teacher_id=uid and a.student_id=p_student
    and (v_all or (p_scope in ('assignment-progress','assignment') and a.assignment_id=p_assignment)
      or (p_scope='practice' and a.assignment_id is null and a.module_id=p_module and a.version=p_version and a.group_id=p_group));
  get diagnostics v_attempts=row_count;
  delete from gep_private.drafts d where d.teacher_id=uid and d.student_id=p_student
    and (v_all or (p_scope in ('assignment-progress','assignment') and d.assignment_id=p_assignment)
      or (p_scope='practice' and d.assignment_id is null and d.module_id=p_module and d.version=p_version and d.group_id=p_group));
  get diagnostics v_drafts=row_count;
  if p_scope in ('student','assignment') then
    delete from gep_private.assignments a where a.teacher_id=uid and a.student_id=p_student
      and (p_scope='student' or a.id=p_assignment);
    get diagnostics v_assignments=row_count;
  end if;
  if p_scope='student' then
    delete from gep_private.students s where s.id=p_student and s.teacher_id=uid;
  else
    if p_scope='assignment' then
      delete from gep_private.progress_resets r where r.student_id=p_student and r.scope=v_scope;
    else
      if p_scope='all-progress' then delete from gep_private.progress_resets r where r.student_id=p_student; end if;
      insert into gep_private.progress_resets(student_id,scope) values(p_student,v_scope)
        on conflict(student_id,scope) do update set token=excluded.token;
    end if;
    update gep_private.students s set last_activity_at=greatest(s.created_at,
      (select max(a.submitted_at) from gep_private.attempts a where a.student_id=p_student and a.teacher_id=uid),
      (select max(d.updated_at) from gep_private.drafts d where d.student_id=p_student and d.teacher_id=uid))
      where s.id=p_student and s.teacher_id=uid;
  end if;
  return jsonb_build_object('scope',p_scope,'student_removed',p_scope='student',
    'responses',v_responses,'attempts',v_attempts,'drafts',v_drafts,'assignments',v_assignments);
end $$;

-- Read-only deployment check; no roster or learning data are exposed.
create or replace function public.gep_management_status()
returns boolean language sql stable security invoker set search_path = '' as $$ select true $$;
create or replace function public.gep_write_blank_status()
returns boolean language sql stable security invoker set search_path = '' as $$ select true $$;
create or replace function public.gep_teacher_remove(p_student uuid,p_confirmation text,p_scope text,p_module text,p_version text,p_group text,p_assignment uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select gep_private.teacher_remove(p_student,p_confirmation,p_scope,p_module,p_version,p_group,p_assignment)
$$;
create or replace function public.gep_save_draft(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb,p_progress_token text)
returns jsonb language sql security invoker set search_path = '' as $$
  select gep_private.save_draft(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers,p_progress_token)
$$;
create or replace function public.gep_submit(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb,p_request_id uuid,p_progress_token text)
returns jsonb language sql security invoker set search_path = '' as $$
  select gep_private.submit(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers,p_request_id,p_progress_token)
$$;

revoke execute on function gep_private.answer_filled(jsonb,jsonb) from public, anon, authenticated;
revoke execute on function gep_private.progress_scope(text,text,text,uuid) from public, anon, authenticated;
revoke execute on function gep_private.progress_token(uuid,text,text,text,uuid) from public, anon, authenticated;
revoke execute on function gep_private.check_progress_token(uuid,uuid,text,text,text,text,uuid,text) from public, anon, authenticated;
revoke execute on function gep_private.teacher_remove(uuid,text,text,text,text,text,uuid) from public, anon, authenticated;
revoke execute on function public.gep_teacher_remove(uuid,text,text,text,text,text,uuid) from public, anon, authenticated;
grant execute on function gep_private.teacher_remove(uuid,text,text,text,text,text,uuid) to authenticated;
grant execute on function public.gep_teacher_remove(uuid,text,text,text,text,text,uuid) to authenticated;

revoke execute on function public.gep_management_status() from public, anon, authenticated;
grant execute on function public.gep_management_status() to anon, authenticated;
revoke execute on function public.gep_write_blank_status() from public, anon, authenticated;
grant execute on function public.gep_write_blank_status() to anon, authenticated;
revoke execute on function gep_private.save_draft(text,text,text,text,text,text,uuid,jsonb,text) from public, anon, authenticated;
revoke execute on function public.gep_save_draft(text,text,text,text,text,text,uuid,jsonb,text) from public, anon, authenticated;
grant execute on function gep_private.save_draft(text,text,text,text,text,text,uuid,jsonb,text) to anon, authenticated;
grant execute on function public.gep_save_draft(text,text,text,text,text,text,uuid,jsonb,text) to anon, authenticated;
revoke execute on function gep_private.submit(text,text,text,text,text,text,uuid,jsonb,uuid,text) from public, anon, authenticated;
revoke execute on function public.gep_submit(text,text,text,text,text,text,uuid,jsonb,uuid,text) from public, anon, authenticated;
grant execute on function gep_private.submit(text,text,text,text,text,text,uuid,jsonb,uuid,text) to anon, authenticated;
grant execute on function public.gep_submit(text,text,text,text,text,text,uuid,jsonb,uuid,text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
