-- Grammar Explanation and Practice: isolated tables and RPCs, existing Auth.
-- Run as postgres in the existing Supabase SQL Editor. No existing tables,
-- auth configuration, policies, or is_teacher() implementation are changed.
begin;
do $$
begin
  if to_regprocedure('public.is_teacher()') is null then
    raise exception 'Existing public.is_teacher() is required for teacher login';
  end if;
end $$;

create schema if not exists gep_private;
revoke all on schema gep_private from public;
grant usage on schema gep_private to anon, authenticated;

create table if not exists gep_private.releases (
  module_id text not null,
  version text not null,
  title text not null,
  digest text not null,
  primary key (module_id, version)
);
create table if not exists gep_private.groups (
  module_id text not null,
  version text not null,
  group_id text not null,
  label text not null,
  title text not null,
  kind text not null check (kind in ('lesson','board','final')),
  position integer not null,
  question_count integer not null check (question_count>0),
  primary key (module_id,version,group_id),
  foreign key (module_id,version) references gep_private.releases
);
create table if not exists gep_private.questions (
  module_id text not null,
  version text not null,
  group_id text not null,
  question_id text not null,
  position integer not null,
  kind text not null check (kind in ('choice','write')),
  payload jsonb not null,
  primary key (module_id,version,group_id,question_id),
  foreign key (module_id,version,group_id) references gep_private.groups
);
create table if not exists gep_private.classes (
  teacher_id uuid primary key,
  join_token text not null unique,
  created_at timestamptz not null default now()
);
create table if not exists gep_private.students (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9]{2,8}$'),
  secret_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  unique (teacher_id,code)
);
create table if not exists gep_private.assignments (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null,
  student_id uuid not null references gep_private.students,
  module_id text not null,
  version text not null,
  group_id text not null,
  title text not null,
  created_at timestamptz not null default now(),
  due_at timestamptz,
  foreign key (module_id,version,group_id) references gep_private.groups
);
create table if not exists gep_private.drafts (
  actor_key uuid not null,
  teacher_id uuid not null,
  student_id uuid references gep_private.students,
  module_id text not null,
  version text not null,
  group_id text not null,
  assignment_id uuid references gep_private.assignments,
  scope text not null,
  kind text not null check (kind in ('choice','write')),
  answers jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (actor_key,module_id,version,group_id,scope,kind),
  foreign key (module_id,version,group_id) references gep_private.groups
);
create table if not exists gep_private.attempts (
  id uuid primary key default gen_random_uuid(),
  actor_key uuid not null,
  teacher_id uuid not null,
  student_id uuid references gep_private.students,
  module_id text not null,
  version text not null,
  group_id text not null,
  assignment_id uuid references gep_private.assignments,
  kind text not null check (kind in ('choice','write')),
  request_id uuid not null,
  submitted_at timestamptz not null default now(),
  answers jsonb not null,
  unique (actor_key,request_id),
  foreign key (module_id,version,group_id) references gep_private.groups
);
create table if not exists gep_private.responses (
  attempt_id uuid not null references gep_private.attempts,
  question_id text not null,
  given jsonb not null,
  auto_status text not null check (auto_status in ('correct','incorrect','needs_review')),
  teacher_status text check (teacher_status in ('correct','incorrect','partial','needs_review')),
  teacher_feedback text,
  graded_at timestamptz,
  graded_by uuid,
  primary key (attempt_id,question_id)
);
create index if not exists gep_assignments_teacher_idx on gep_private.assignments(teacher_id,student_id,created_at desc);
create index if not exists gep_attempts_teacher_idx on gep_private.attempts(teacher_id,student_id,submitted_at desc);
create index if not exists gep_attempts_context_idx on gep_private.attempts(actor_key,module_id,version,group_id,assignment_id,submitted_at desc);
create index if not exists gep_attempts_assignment_idx on gep_private.attempts(assignment_id,submitted_at desc);
create index if not exists gep_drafts_teacher_idx on gep_private.drafts(teacher_id,student_id,updated_at desc);
create index if not exists gep_drafts_assignment_idx on gep_private.drafts(assignment_id);

-- Tables live in our non-exposed schema and are also protected by RLS.
alter table gep_private.releases enable row level security;
alter table gep_private.groups enable row level security;
alter table gep_private.questions enable row level security;
alter table gep_private.classes enable row level security;
alter table gep_private.students enable row level security;
alter table gep_private.assignments enable row level security;
alter table gep_private.drafts enable row level security;
alter table gep_private.attempts enable row level security;
alter table gep_private.responses enable row level security;
revoke all on all tables in schema gep_private from public, anon, authenticated;

create or replace function gep_private.require_teacher()
returns uuid language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not coalesce(public.is_teacher(),false) then
    raise exception 'Teacher login required' using errcode='42501';
  end if;
  return v_uid;
end $$;

create or replace function gep_private.token()
returns text language sql volatile security definer set search_path = '' as $$
  select replace(gen_random_uuid()::text,'-','') || substr(replace(gen_random_uuid()::text,'-',''),1,8)
$$;
create or replace function gep_private.hash_token(p_token text)
returns text language sql immutable security definer set search_path = '' as $$
  select encode(sha256(convert_to(p_token,'UTF8')),'hex')
$$;
create or replace function gep_private.clean_code(p_code text)
returns text language plpgsql immutable security definer set search_path = '' as $$
declare v text:=upper(btrim(coalesce(p_code,'')));
begin
  if v !~ '^[A-Z0-9]{2,8}$' then raise exception 'Student code must contain 2–8 letters or numbers'; end if;
  return v;
end $$;

-- Actor is either an existing authorized teacher trying questions, or a
-- student who proves possession of their personal link/key. Initials alone
-- never authorize access. No Supabase Auth setting has to change.
create or replace function gep_private.actor(p_code text,p_key text)
returns table(actor_key uuid,teacher_id uuid,student_id uuid,code text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(p_code,'')='' and coalesce(p_key,'')='' then
    return query select gep_private.require_teacher(),auth.uid(),null::uuid,'TEACHER'::text;
    return;
  end if;
  if length(coalesce(p_key,''))<>40 then raise exception 'Invalid student access code' using errcode='42501'; end if;
  return query select s.id,s.teacher_id,s.id,s.code
    from gep_private.students s
    where s.active and s.code=gep_private.clean_code(p_code) and s.secret_hash=gep_private.hash_token(p_key);
  if not found then raise exception 'Invalid student access code' using errcode='42501'; end if;
end $$;

create or replace function gep_private.group_context(p_actor uuid,p_student uuid,p_assignment uuid,p_module text,p_version text,p_group text,p_kind text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_kind not in ('choice','write') then raise exception 'Invalid question type'; end if;
  if not exists(select 1 from gep_private.questions q where q.module_id=p_module and q.version=p_version and q.group_id=p_group and q.kind=p_kind) then
    raise exception 'Unknown module version, group or type';
  end if;
  if p_assignment is not null then
    if p_student is null or not exists(
      select 1 from gep_private.assignments a
      where a.id=p_assignment and a.student_id=p_student and a.module_id=p_module and a.version=p_version and a.group_id=p_group
    ) then raise exception 'Assignment is not available to this student' using errcode='42501'; end if;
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
    elsif jsonb_typeof(v.value)<>'string' or char_length(btrim(v.value#>>'{}')) not between 1 and 2000 then
      raise exception 'Written answer must be a nonempty sentence of at most 2000 characters';
    end if;
  end loop;
end $$;

create or replace function gep_private.normalize(p_value text)
returns text language sql immutable security definer set search_path = '' as $$
  select lower(btrim(regexp_replace(regexp_replace(replace(replace(coalesce(p_value,''),'’',''''),'‘',''''),'[.,!?;:。！？、]',' ','g'),'[[:space:]]+',' ','g')))
$$;
create or replace function gep_private.word_form_normalize(p_value text,p_mode text)
returns text language sql immutable security definer set search_path = '' as $$
  with normalized(value) as (
    select btrim(regexp_replace(lower(coalesce(p_value,'')),'[[:space:]]+',' ','g'))
  )
  select case
    when p_mode='unordered-pair' then (
      select string_agg(part,' / ' order by part)
      from regexp_split_to_table(regexp_replace(value,'\mand\M','/','g'),'[[:space:]/,，、；;]+') part
      where part<>''
    )
    when p_mode='degree-pair' then regexp_replace(regexp_replace(value,'[[:space:]]*/[[:space:]]*',' / ','g'),' / the[[:space:]]+',' / ')
    when p_mode='ordered-pair' then regexp_replace(value,'[[:space:]]*/[[:space:]]*',' / ','g')
    else value end
  from normalized
$$;
-- The new sentence courses use the same contraction and punctuation rules as
-- their original interactive HTML. Keep this separate from existing S04 grading.
create or replace function gep_private.syntax_sentence_normalize(p_value text,p_mode text)
returns text language plpgsql immutable security definer set search_path = '' as $$
declare v text:=lower(normalize(coalesce(p_value,''),NFKC));
begin
  v:=replace(replace(v,'’',''''),'‘','''');
  if p_mode='syntax-blocks' then
    v:=regexp_replace(v,'[“”"]','','g');
    v:=regexp_replace(v,$re$\m(he|she|it|there)'s (?=got\M|been\M)$re$,$re$\1 has $re$,'g');
    v:=regexp_replace(v,$re$\m(it|he|she|there|here|that|what|where|who|how)'s\M$re$,$re$\1 is$re$,'g');
  else
    v:=regexp_replace(v,$re$\m(it|he|she|there)'s\M$re$,$re$\1 is$re$,'g');
  end if;
  v:=regexp_replace(v,$re$\mi'm\M$re$,'i am','g');
  v:=regexp_replace(v,$re$\m(we|you|they|there)'re\M$re$,$re$\1 are$re$,'g');
  v:=regexp_replace(v,$re$\m(i|you|we|they)'ve\M$re$,$re$\1 have$re$,'g');
  v:=regexp_replace(v,$re$\m(i|you|we|they|he|she|it|there)'ll\M$re$,$re$\1 will$re$,'g');
  if p_mode='syntax-blocks' then
    v:=regexp_replace(v,$re$\m(are|is|was|were|do|does|did|have|has|had|could|would|should|must)n't\M$re$,$re$\1 not$re$,'g');
    v:=regexp_replace(v,$re$\mcan't\M$re$,'cannot','g');
    v:=regexp_replace(v,$re$\mwon't\M$re$,'will not','g');
    v:=regexp_replace(v,$re$(\d)[.:](?=\d\d\M)$re$,$re$\1:$re$,'g');
    v:=regexp_replace(v,$re$(?<!\w)'|'(?!\w)$re$,'','g');
    v:=regexp_replace(v,$re$(?<!\d)[.!?;,]+|[.!?;,]+(?!\d)$re$,' ','g');
  else
    v:=regexp_replace(v,$re$\m(are|is|was|were|do|does|did)n't\M$re$,$re$\1 not$re$,'g');
    v:=regexp_replace(v,$re$\mwon't\M$re$,'will not','g');
    v:=regexp_replace(btrim(replace(v,',',' ')),'[.!?]+$','','g');
  end if;
  return btrim(regexp_replace(v,'[[:space:]]+',' ','g'));
end $$;
create or replace function gep_private.auto_status(p_payload jsonb,p_given jsonb)
returns text language sql immutable security definer set search_path = '' as $$
  select case
    when p_payload->>'type'='choice' then case when (p_given#>>'{}')::integer=(p_payload->>'correct')::integer then 'correct' else 'incorrect' end
    when p_payload ? 'word_form_mode' then case
      when gep_private.word_form_normalize(p_given#>>'{}',p_payload->>'word_form_mode')=gep_private.word_form_normalize(p_payload->>'answer',p_payload->>'word_form_mode')
        or exists(select 1 from jsonb_array_elements_text(coalesce(p_payload->'variants','[]'::jsonb)) v
          where gep_private.word_form_normalize(v,p_payload->>'word_form_mode')=gep_private.word_form_normalize(p_given#>>'{}',p_payload->>'word_form_mode'))
      then 'correct' else 'incorrect' end
    when p_payload ? 'sentence_mode' then case
      when gep_private.syntax_sentence_normalize(p_given#>>'{}',p_payload->>'sentence_mode')=gep_private.syntax_sentence_normalize(p_payload->>'answer',p_payload->>'sentence_mode')
        or exists(select 1 from jsonb_array_elements_text(coalesce(p_payload->'variants','[]'::jsonb)) v
          where gep_private.syntax_sentence_normalize(v,p_payload->>'sentence_mode')=gep_private.syntax_sentence_normalize(p_given#>>'{}',p_payload->>'sentence_mode'))
      then 'correct' else 'needs_review' end
    when gep_private.normalize(p_given#>>'{}')=gep_private.normalize(p_payload->>'answer')
      or exists(select 1 from jsonb_array_elements_text(coalesce(p_payload->'variants','[]'::jsonb)) v where gep_private.normalize(v)=gep_private.normalize(p_given#>>'{}'))
      then 'correct'
    else 'needs_review' end
$$;

create or replace function gep_private.feedback(p_payload jsonb,p_given jsonb,p_auto text,p_manual text,p_note text)
returns jsonb language sql immutable security definer set search_path = '' as $$
  select jsonb_build_object(
    'given',p_given,'auto_status',p_auto,'status',coalesce(p_manual,p_auto),'teacher_status',p_manual,'teacher_feedback',p_note,
    'correct',p_payload->'correct','answer',p_payload->'answer','variants',coalesce(p_payload->'variants','[]'::jsonb),
    'target',p_payload->'target','explanation',p_payload->'explanation','source',p_payload->'source'
  )
$$;

create or replace function gep_private.release_status(p_module text,p_version text,p_digest text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select 1 from gep_private.releases r where r.module_id=p_module and r.version=p_version and r.digest=p_digest)
$$;
create or replace function gep_private.me(p_code text,p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a record;
begin
  select * into a from gep_private.actor(p_code,p_key);
  return jsonb_build_object('role',case when a.student_id is null then 'teacher' else 'student' end,'student_id',a.student_id,'code',a.code);
end $$;

create or replace function gep_private.teacher_class(p_reset boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher(); v text;
begin
  insert into gep_private.classes(teacher_id,join_token) values(uid,gep_private.token()) on conflict (teacher_id) do nothing;
  if p_reset then update gep_private.classes set join_token=gep_private.token() where teacher_id=uid; end if;
  select c.join_token into v from gep_private.classes c where c.teacher_id=uid;
  return jsonb_build_object('join_token',v);
end $$;
create or replace function gep_private.student_register(p_join text,p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid; v_code text:=gep_private.clean_code(p_code); v_key text:=gep_private.token(); v_id uuid;
begin
  if length(coalesce(p_join,''))<>40 then raise exception 'Invalid classroom invitation' using errcode='42501'; end if;
  select c.teacher_id into uid from gep_private.classes c where c.join_token=p_join;
  if uid is null then raise exception 'Invalid classroom invitation' using errcode='42501'; end if;
  insert into gep_private.students(teacher_id,code,secret_hash) values(uid,v_code,gep_private.hash_token(v_key))
    on conflict (teacher_id,code) do nothing returning id into v_id;
  if v_id is null then raise exception 'Student code already registered; ask the teacher for a personal link'; end if;
  return jsonb_build_object('student_id',v_id,'code',v_code,'key',v_key);
end $$;
create or replace function gep_private.teacher_issue_student(p_code text,p_reset boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher(); v_code text:=gep_private.clean_code(p_code); v_key text:=gep_private.token(); v_id uuid;
begin
  insert into gep_private.students(teacher_id,code,secret_hash) values(uid,v_code,gep_private.hash_token(v_key))
    on conflict (teacher_id,code) do nothing returning id into v_id;
  if v_id is null then
    if not p_reset then raise exception 'Student already exists; confirm regeneration of the personal link'; end if;
    update gep_private.students set secret_hash=gep_private.hash_token(v_key),active=true
      where teacher_id=uid and code=v_code returning id into v_id;
  end if;
  return jsonb_build_object('student_id',v_id,'code',v_code,'key',v_key);
end $$;

create or replace function gep_private.save_draft(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  select * into a from gep_private.actor(p_code,p_key);
  perform gep_private.group_context(a.actor_key,a.student_id,p_assignment,p_module,p_version,p_group,p_kind);
  perform gep_private.validate_answers(p_module,p_version,p_group,p_kind,p_answers);
  insert into gep_private.drafts(actor_key,teacher_id,student_id,module_id,version,group_id,assignment_id,scope,kind,answers)
    values(a.actor_key,a.teacher_id,a.student_id,p_module,p_version,p_group,p_assignment,coalesce(p_assignment::text,'practice'),p_kind,p_answers)
    on conflict(actor_key,module_id,version,group_id,scope,kind)
    do update set answers=excluded.answers,updated_at=now();
  if a.student_id is not null then update gep_private.students set last_activity_at=now() where id=a.student_id; end if;
  return jsonb_build_object('saved',true);
end $$;

create or replace function gep_private.attempt_feedback(p_attempt uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('attempt_id',a.id,'submitted_at',a.submitted_at,'feedback',
    coalesce((select jsonb_object_agg(r.question_id,gep_private.feedback(q.payload,r.given,r.auto_status,r.teacher_status,r.teacher_feedback))
      from gep_private.responses r
      join gep_private.questions q on q.module_id=a.module_id and q.version=a.version and q.group_id=a.group_id and q.question_id=r.question_id
      where r.attempt_id=a.id),'{}'::jsonb))
  from gep_private.attempts a where a.id=p_attempt
$$;
create or replace function gep_private.submit(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a record; v_id uuid; v_existing gep_private.attempts%rowtype; v record;
begin
  select * into a from gep_private.actor(p_code,p_key);
  perform gep_private.group_context(a.actor_key,a.student_id,p_assignment,p_module,p_version,p_group,p_kind);
  perform gep_private.validate_answers(p_module,p_version,p_group,p_kind,p_answers);
  if p_answers='{}'::jsonb or p_request_id is null then raise exception 'Submit at least one answer'; end if;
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
    select e.key,e.value,q.payload from jsonb_each(p_answers) e
    join gep_private.questions q on q.module_id=p_module and q.version=p_version and q.group_id=p_group and q.question_id=e.key
  loop
    insert into gep_private.responses(attempt_id,question_id,given,auto_status)
      values(v_id,v.key,v.value,gep_private.auto_status(v.payload,v.value));
  end loop;
  perform gep_private.save_draft(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers);
  return gep_private.attempt_feedback(v_id);
end $$;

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
  return jsonb_build_object('drafts',drafts,'feedback',latest);
end $$;

create or replace function gep_private.assignment_details(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id',a.id,'student_id',a.student_id,'code',s.code,'module_id',a.module_id,'version',a.version,'group_id',a.group_id,'label',g.label,
    'title',a.title,'group_title',g.title,'kind',g.kind,'created_at',a.created_at,'due_at',a.due_at,'total',g.question_count,
    'submitted',p.submitted,'answered',p.answered,'last_submitted_at',p.last_submitted_at,
    'status',case when p.submitted=g.question_count then 'completed' when p.answered>0 then 'in_progress' else 'not_started' end
  )
  from gep_private.assignments a
  join gep_private.students s on s.id=a.student_id
  join gep_private.groups g on g.module_id=a.module_id and g.version=a.version and g.group_id=a.group_id
  cross join lateral (
    select
      (select count(distinct r.question_id) from gep_private.attempts x join gep_private.responses r on r.attempt_id=x.id where x.assignment_id=a.id)::integer as submitted,
      (select count(distinct z.qid) from (
         select r.question_id qid from gep_private.attempts x join gep_private.responses r on r.attempt_id=x.id where x.assignment_id=a.id
         union select jsonb_object_keys(d.answers) from gep_private.drafts d where d.assignment_id=a.id
       ) z)::integer as answered,
      (select max(x.submitted_at) from gep_private.attempts x where x.assignment_id=a.id) as last_submitted_at
  ) p
  where a.id=p_id
$$;
create or replace function gep_private.student_tasks(p_code text,p_key text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a record;
begin
  select * into a from gep_private.actor(p_code,p_key);
  if a.student_id is null then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(gep_private.assignment_details(x.id) order by x.due_at nulls last,x.created_at desc) from gep_private.assignments x where x.student_id=a.student_id),'[]'::jsonb);
end $$;
create or replace function gep_private.teacher_assign(p_students uuid[],p_module text,p_version text,p_groups text[],p_due timestamptz,p_title text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher(); sid uuid; gid text; v_ids uuid[]:='{}'; v_id uuid; v_title text;
begin
  if coalesce(cardinality(p_students),0)=0 or coalesce(cardinality(p_groups),0)=0 then raise exception 'Select students and practice groups'; end if;
  if cardinality(p_students)*cardinality(p_groups)>1000 then raise exception 'Too many assignments in one request'; end if;
  for sid in select distinct unnest(p_students)
  loop
    if not exists(select 1 from gep_private.students s where s.id=sid and s.teacher_id=uid and s.active) then raise exception 'Student is not in your roster' using errcode='42501'; end if;
    for gid in select distinct unnest(p_groups)
    loop
      select g.label||' · '||g.title into v_title from gep_private.groups g where g.module_id=p_module and g.version=p_version and g.group_id=gid;
      if v_title is null then raise exception 'Unknown practice group'; end if;
      if length(coalesce(p_title,''))>200 then raise exception 'Assignment title too long'; end if;
      insert into gep_private.assignments(teacher_id,student_id,module_id,version,group_id,title,due_at)
        values(uid,sid,p_module,p_version,gid,coalesce(nullif(btrim(p_title),''),v_title),p_due) returning id into v_id;
      v_ids:=array_append(v_ids,v_id);
    end loop;
  end loop;
  return jsonb_build_object('created',cardinality(v_ids),'assignment_ids',to_jsonb(v_ids));
end $$;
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
        count(distinct v.question_id)::integer answered,
        count(distinct v.question_id) filter(where v.is_submitted)::integer submitted,
        max(v.updated_at) as last_activity
      from (
        select a.student_id,a.module_id,a.version,a.group_id,r.question_id,a.submitted_at as updated_at,true as is_submitted
          from gep_private.attempts a join gep_private.responses r on r.attempt_id=a.id where a.teacher_id=uid and a.student_id is not null and a.assignment_id is null
        union all
        select d.student_id,d.module_id,d.version,d.group_id,jsonb_object_keys(d.answers),d.updated_at,false
          from gep_private.drafts d where d.teacher_id=uid and d.student_id is not null and d.assignment_id is null
      ) v join gep_private.students s on s.id=v.student_id
      join gep_private.groups g on g.module_id=v.module_id and g.version=v.version and g.group_id=v.group_id
      group by v.student_id,s.code,v.module_id,v.version,v.group_id,g.label,g.title,g.question_count
    ) p),'[]'::jsonb)
  );
end $$;
create or replace function gep_private.teacher_attempts(p_student uuid,p_limit integer,p_offset integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher();
begin
  if p_student is not null and not exists(select 1 from gep_private.students s where s.id=p_student and s.teacher_id=uid) then raise exception 'Student is not in your roster' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(x.item order by x.submitted_at desc,x.id desc) from (
    select a.id,a.submitted_at,jsonb_build_object(
      'id',a.id,'student_id',a.student_id,'code',s.code,'module_id',a.module_id,'version',a.version,'group_id',a.group_id,
      'label',g.label,'title',g.title,'kind',a.kind,'assignment_id',a.assignment_id,'assignment_title',ax.title,'submitted_at',a.submitted_at,
      'responses',coalesce((select jsonb_agg(
        jsonb_build_object('question_id',r.question_id,'question',q.payload-'correct'-'answer'-'variants'-'explanation'-'source'-'target') ||
        gep_private.feedback(q.payload,r.given,r.auto_status,r.teacher_status,r.teacher_feedback) ||
        jsonb_build_object('graded_at',r.graded_at)
        order by q.position) from gep_private.responses r
        join gep_private.questions q on q.module_id=a.module_id and q.version=a.version and q.group_id=a.group_id and q.question_id=r.question_id
        where r.attempt_id=a.id),'[]'::jsonb)
    ) item
    from gep_private.attempts a join gep_private.students s on s.id=a.student_id
    join gep_private.groups g on g.module_id=a.module_id and g.version=a.version and g.group_id=a.group_id
    left join gep_private.assignments ax on ax.id=a.assignment_id
    where a.teacher_id=uid and (p_student is null or a.student_id=p_student)
    order by a.submitted_at desc,a.id desc limit greatest(1,least(coalesce(p_limit,50),100)) offset greatest(0,coalesce(p_offset,0))
  ) x),'[]'::jsonb);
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
        and a.id=r.attempt_id and a.kind='write' and a.teacher_id=uid and a.student_id is not null;
    if not found then raise exception 'Writing answer is not in your roster' using errcode='42501'; end if;
    n:=n+1;
  end loop;
  return jsonb_build_object('graded',n);
end $$;

-- Public RPC wrappers run as the caller. The privileged implementation is
-- in the private schema, pins search_path, and checks all actor/ownership data.
create or replace function public.gep_release_status(p_module text,p_version text,p_digest text)
returns boolean language sql stable security invoker set search_path = '' as $$ select gep_private.release_status(p_module,p_version,p_digest) $$;
create or replace function public.gep_me(p_code text,p_key text)
returns jsonb language sql stable security invoker set search_path = '' as $$ select gep_private.me(p_code,p_key) $$;
create or replace function public.gep_teacher_class(p_reset boolean)
returns jsonb language sql security invoker set search_path = '' as $$ select gep_private.teacher_class(p_reset) $$;
create or replace function public.gep_student_register(p_join text,p_code text)
returns jsonb language sql security invoker set search_path = '' as $$ select gep_private.student_register(p_join,p_code) $$;
create or replace function public.gep_teacher_issue_student(p_code text,p_reset boolean)
returns jsonb language sql security invoker set search_path = '' as $$ select gep_private.teacher_issue_student(p_code,p_reset) $$;
create or replace function public.gep_save_draft(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb)
returns jsonb language sql security invoker set search_path = '' as $$ select gep_private.save_draft(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers) $$;
create or replace function public.gep_submit(p_code text,p_key text,p_module text,p_version text,p_group text,p_kind text,p_assignment uuid,p_answers jsonb,p_request_id uuid)
returns jsonb language sql security invoker set search_path = '' as $$ select gep_private.submit(p_code,p_key,p_module,p_version,p_group,p_kind,p_assignment,p_answers,p_request_id) $$;
create or replace function public.gep_state(p_code text,p_key text,p_module text,p_version text,p_group text,p_assignment uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$ select gep_private.state(p_code,p_key,p_module,p_version,p_group,p_assignment) $$;
create or replace function public.gep_student_tasks(p_code text,p_key text)
returns jsonb language sql stable security invoker set search_path = '' as $$ select gep_private.student_tasks(p_code,p_key) $$;
create or replace function public.gep_teacher_assign(p_students uuid[],p_module text,p_version text,p_groups text[],p_due timestamptz,p_title text)
returns jsonb language sql security invoker set search_path = '' as $$ select gep_private.teacher_assign(p_students,p_module,p_version,p_groups,p_due,p_title) $$;
create or replace function public.gep_teacher_overview()
returns jsonb language sql stable security invoker set search_path = '' as $$ select gep_private.teacher_overview() $$;
create or replace function public.gep_teacher_attempts(p_student uuid,p_limit integer,p_offset integer)
returns jsonb language sql stable security invoker set search_path = '' as $$ select gep_private.teacher_attempts(p_student,p_limit,p_offset) $$;
create or replace function public.gep_teacher_grade(p_reviews jsonb)
returns jsonb language sql security invoker set search_path = '' as $$ select gep_private.teacher_grade(p_reviews) $$;

revoke execute on all functions in schema gep_private from public, anon, authenticated;
-- Only the specific wrappers and their validated implementations are callable.
do $$
declare f record; role_list text;
begin
  for f in select n.nspname as schema_name,p.proname,p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where (n.nspname='public' and p.proname in ('gep_release_status','gep_me','gep_teacher_class','gep_student_register','gep_teacher_issue_student','gep_save_draft','gep_submit','gep_state','gep_student_tasks','gep_teacher_assign','gep_teacher_overview','gep_teacher_attempts','gep_teacher_grade'))
       or (n.nspname='gep_private' and p.proname in ('release_status','me','teacher_class','student_register','teacher_issue_student','save_draft','submit','state','student_tasks','teacher_assign','teacher_overview','teacher_attempts','teacher_grade'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated',f.signature);
    if f.proname like 'gep_teacher_%' or f.proname like 'teacher_%' then
      role_list:='authenticated';
    else role_list:='anon, authenticated'; end if;
    execute format('grant execute on function %s to %s',f.signature,role_list);
  end loop;
end $$;
commit;
