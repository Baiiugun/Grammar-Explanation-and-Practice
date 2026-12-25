-- Apply after 02-teacher-management.sql. Existing student access keys stay valid.
begin;

-- Keep recoverable credentials separate from the roster and progress data.
-- Older students receive a second key only when a teacher requests their link.
create table if not exists gep_private.student_link_keys (
  student_id uuid primary key references gep_private.students on delete cascade,
  link_key text not null check (length(link_key)=40)
);
alter table gep_private.student_link_keys enable row level security;
revoke all on gep_private.student_link_keys from public,anon,authenticated;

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
    where s.active and s.code=gep_private.clean_code(p_code)
      and gep_private.hash_token(p_key) in (s.secret_hash,
        (select gep_private.hash_token(k.link_key) from gep_private.student_link_keys k where k.student_id=s.id));
  if not found then raise exception 'Invalid student access code' using errcode='42501'; end if;
end $$;

create or replace function gep_private.check_progress_token(p_student uuid,p_teacher uuid,p_key text,p_module text,p_version text,p_group text,p_assignment uuid,p_progress_token text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_student is null then return; end if;
  -- Share the student row lock with teacher removals and recheck credentials
  -- after waiting, so a concurrent submission cannot recreate deleted data.
  perform 1 from gep_private.students s where s.id=p_student and s.teacher_id=p_teacher and s.active for update;
  if not found or not exists(
    select 1 from gep_private.students s left join gep_private.student_link_keys k on k.student_id=s.id
    where s.id=p_student and gep_private.hash_token(p_key) in (s.secret_hash,gep_private.hash_token(k.link_key))
  ) then raise exception 'Invalid student access code' using errcode='42501'; end if;
  if coalesce(p_progress_token,'') is distinct from gep_private.progress_token(p_student,p_module,p_version,p_group,p_assignment) then
    raise exception 'Learning progress was reset; reload your exercise';
  end if;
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
  insert into gep_private.student_link_keys(student_id,link_key) values(v_id,v_key);
  return jsonb_build_object('student_id',v_id,'code',v_code,'key',v_key);
end $$;

create or replace function gep_private.teacher_issue_student(p_code text,p_reset boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher(); v_code text:=gep_private.clean_code(p_code); v_key text:=gep_private.token(); v_id uuid;
begin
  insert into gep_private.students(teacher_id,code,secret_hash) values(uid,v_code,gep_private.hash_token(v_key))
    on conflict (teacher_id,code) do nothing returning id into v_id;
  if v_id is null then
    if p_reset is not true then raise exception 'Student already exists; confirm regeneration of the personal link'; end if;
    update gep_private.students set secret_hash=gep_private.hash_token(v_key),active=true
      where teacher_id=uid and code=v_code returning id into v_id;
  end if;
  insert into gep_private.student_link_keys(student_id,link_key) values(v_id,v_key)
    on conflict (student_id) do update set link_key=excluded.link_key;
  return jsonb_build_object('student_id',v_id,'code',v_code,'key',v_key);
end $$;

create or replace function gep_private.teacher_student_link(p_student uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_teacher uuid:=gep_private.require_teacher(); v_code text; v_key text;
begin
  -- Serialize first retrieval with other requests, explicit resets and deletions.
  select s.code into v_code
  from gep_private.students s
  where s.id=p_student and s.teacher_id=v_teacher and s.active for update;
  if not found then raise exception 'Active student is not in your roster' using errcode='42501'; end if;
  select k.link_key into v_key from gep_private.student_link_keys k where k.student_id=p_student;
  if not found then
    v_key:=gep_private.token();
    insert into gep_private.student_link_keys(student_id,link_key) values(p_student,v_key);
  end if;
  return jsonb_build_object('student_id',p_student,'code',v_code,'key',v_key);
end $$;

create or replace function public.gep_teacher_student_link(p_student uuid)
returns jsonb language sql security invoker set search_path = '' as $$
  select gep_private.teacher_student_link(p_student)
$$;

revoke execute on function gep_private.teacher_student_link(uuid) from public,anon,authenticated;
revoke execute on function public.gep_teacher_student_link(uuid) from public,anon,authenticated;
grant execute on function gep_private.teacher_student_link(uuid) to authenticated;
grant execute on function public.gep_teacher_student_link(uuid) to authenticated;

commit;
