-- Optional, read-only teacher drill-down. Apply after 02-teacher-management.sql.
begin;

create or replace function gep_private.teacher_practice_details(
  p_student uuid,p_module text,p_version text,p_group text,p_before_time timestamptz,p_before_id uuid
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare uid uuid:=gep_private.require_teacher();
begin
  if not exists(select 1 from gep_private.students s where s.id=p_student and s.teacher_id=uid) then
    raise exception 'Student is not in your roster' using errcode='42501';
  end if;
  if not exists(select 1 from gep_private.groups g where g.module_id=p_module and g.version=p_version and g.group_id=p_group) then
    raise exception 'Unknown practice group';
  end if;

  return (
    with practice_attempts as (
      select a.id,a.kind,a.submitted_at
      from gep_private.attempts a
      where a.actor_key=p_student and a.student_id=p_student and a.teacher_id=uid and a.assignment_id is null
        and a.module_id=p_module and a.version=p_version and a.group_id=p_group
    ), page as (
      select a.id,a.kind,a.submitted_at
      from practice_attempts a
      where p_before_time is null or (a.submitted_at,a.id)<(p_before_time,p_before_id)
      order by a.submitted_at desc,a.id desc limit 11
    ), questions as (
      select q.question_id,q.kind,q.position,q.payload,
        q.payload-'correct'-'answer'-'variants'-'explanation'-'source'-'target' as prompt
      from gep_private.questions q
      where q.module_id=p_module and q.version=p_version and q.group_id=p_group
    ), submitted_questions as (
      select r.question_id,a.kind,bool_or(gep_private.answer_filled(q.payload,r.given)) as answered
      from practice_attempts a join gep_private.responses r on r.attempt_id=a.id
      join questions q on q.question_id=r.question_id and q.kind=a.kind
      where p_before_time is null
      group by r.question_id,a.kind
    ), latest as (
      select distinct on (r.question_id,a.kind)
        r.question_id,a.kind,a.submitted_at,r.given,r.graded_at,
        gep_private.feedback(q.payload,r.given,r.auto_status,r.teacher_status,r.teacher_feedback) as feedback
      from practice_attempts a join gep_private.responses r on r.attempt_id=a.id
      join questions q on q.question_id=r.question_id and q.kind=a.kind
      where p_before_time is null
      order by r.question_id,a.kind,a.submitted_at desc,a.id desc
    ), snapshots as (
      select q.question_id,q.kind,q.position,q.prompt,
        coalesce(s.answered,false) or gep_private.answer_filled(q.payload,d.answers->q.question_id) as answered,
        s.question_id is not null as submitted,
        l.feedback || jsonb_build_object('submitted_at',l.submitted_at,'graded_at',l.graded_at) as latest,
        case when d.answers ? q.question_id and
          (l.submitted_at is null or (d.updated_at>l.submitted_at and (d.answers->q.question_id) is distinct from l.given))
          then jsonb_build_object('given',d.answers->q.question_id,'updated_at',d.updated_at,
            'filled',gep_private.answer_filled(q.payload,d.answers->q.question_id))
        end as draft
      from questions q
      left join submitted_questions s on s.question_id=q.question_id and s.kind=q.kind
      left join latest l on l.question_id=q.question_id and l.kind=q.kind
      left join gep_private.drafts d on d.actor_key=p_student and d.student_id=p_student and d.teacher_id=uid
        and d.module_id=p_module and d.version=p_version and d.group_id=p_group
        and d.assignment_id is null and d.scope='practice' and d.kind=q.kind
      where p_before_time is null
    )
    select jsonb_build_object(
      'questions',(select coalesce(jsonb_agg(to_jsonb(s)-'position' order by s.position,s.question_id),'[]'::jsonb) from snapshots s),
      'has_more',(select count(*)>10 from page),
      'attempts',coalesce((select jsonb_agg(jsonb_build_object(
        'id',a.id,'kind',a.kind,'submitted_at',a.submitted_at,
        'responses', (select coalesce(jsonb_agg(jsonb_build_object('question_id',r.question_id,'graded_at',r.graded_at)
          || gep_private.feedback(q.payload,r.given,r.auto_status,r.teacher_status,r.teacher_feedback)
          order by q.position,q.question_id),'[]'::jsonb)
          from gep_private.responses r join questions q on q.question_id=r.question_id and q.kind=a.kind
          where r.attempt_id=a.id)
      ) order by a.submitted_at desc,a.id desc) from (
        select * from page order by submitted_at desc,id desc limit 10
      ) a),'[]'::jsonb)
    )
  );
end $$;

create or replace function public.gep_teacher_practice_details(
  p_student uuid,p_module text,p_version text,p_group text,p_before_time timestamptz default null,p_before_id uuid default null
)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select gep_private.teacher_practice_details(p_student,p_module,p_version,p_group,p_before_time,p_before_id)
$$;

revoke execute on function gep_private.teacher_practice_details(uuid,text,text,text,timestamptz,uuid) from public,anon;
revoke execute on function public.gep_teacher_practice_details(uuid,text,text,text,timestamptz,uuid) from public,anon;
grant execute on function gep_private.teacher_practice_details(uuid,text,text,text,timestamptz,uuid) to authenticated;
grant execute on function public.gep_teacher_practice_details(uuid,text,text,text,timestamptz,uuid) to authenticated;

commit;
