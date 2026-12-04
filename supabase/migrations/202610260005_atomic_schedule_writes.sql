-- 整单同步与批量班次修改统一在单个事务中完成。

alter table public.work_calendar_members alter column role set default 'viewer';

create or replace function public.work_calendar_schedule_snapshot(p_workspace_id text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(
    p.project_payload || jsonb_build_object(
      'assignments', coalesce(a.assignments, '[]'::jsonb),
      'managerIds', coalesce(a.manager_ids, '[]'::jsonb),
      'workerIds', coalesce(a.worker_ids, '[]'::jsonb),
      'managerEnabled', coalesce(a.manager_enabled, false),
      'workerEnabled', coalesce(a.worker_enabled, false)
    ) order by p.start_date, p.project_id
  ), '[]'::jsonb)
  from public.schedule_projects p
  left join lateral (
    select
      jsonb_agg(jsonb_build_object(
        'id', s.shift_id,
        'personId', s.person_id,
        'role', s.role,
        'trade', s.trade_tag,
        'segmentStart', to_char(s.start_date, 'YYYY-MM-DD'),
        'segmentEnd', to_char(s.end_date, 'YYYY-MM-DD'),
        'note', s.note
      ) order by s.start_date, s.shift_id) as assignments,
      jsonb_agg(distinct s.person_id order by s.person_id)
        filter (where s.role = 'manager') as manager_ids,
      jsonb_agg(distinct s.person_id order by s.person_id)
        filter (where s.role = 'worker') as worker_ids,
      bool_or(s.role = 'manager') as manager_enabled,
      bool_or(s.role = 'worker') as worker_enabled
    from public.schedule_shifts s
    where s.workspace_id = p.workspace_id and s.project_id = p.project_id
  ) a on true
  where p.workspace_id = p_workspace_id;
$$;

revoke all on function public.work_calendar_schedule_snapshot(text) from public;
grant execute on function public.work_calendar_schedule_snapshot(text) to service_role;

create or replace function public.apply_work_calendar_project_state(
  p_workspace_id text,
  p_expected_revision timestamptz,
  p_payload jsonb
) returns table(status text, revision timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_id text := p_workspace_id || ':projects';
  v_current timestamptz;
  v_next timestamptz;
  v_canonical jsonb;
begin
  if p_workspace_id is null or btrim(p_workspace_id) = '' or p_payload is null
    or jsonb_typeof(p_payload) <> 'array' then
    return query select 'INVALID_STATE'::text, null::timestamptz;
    return;
  end if;
  if exists (
      select 1
      from jsonb_array_elements(p_payload) item
      where jsonb_typeof(item) <> 'object'
        or nullif(item->>'id', '') is null
        or coalesce(item->>'startDate', '') !~ '^\d{4}-\d{2}-\d{2}$'
        or coalesce(item->>'endDate', '') !~ '^\d{4}-\d{2}-\d{2}$'
        or jsonb_typeof(item->'assignments') is distinct from 'array'
    )
    or exists (
      select 1 from jsonb_array_elements(p_payload) item
      group by item->>'id' having count(*) > 1
    )
    or exists (
      select 1
      from jsonb_array_elements(p_payload) item
      cross join lateral jsonb_array_elements(case when jsonb_typeof(item->'assignments') = 'array' then item->'assignments' else '[]'::jsonb end) assignment
      where jsonb_typeof(assignment) <> 'object'
        or nullif(assignment->>'id', '') is null
        or nullif(assignment->>'personId', '') is null
        or coalesce(assignment->>'role', '') not in ('manager', 'worker')
        or coalesce(assignment->>'segmentStart', '') !~ '^\d{4}-\d{2}-\d{2}$'
        or coalesce(assignment->>'segmentEnd', '') !~ '^\d{4}-\d{2}-\d{2}$'
    )
    or exists (
      select 1
      from jsonb_array_elements(p_payload) item
      cross join lateral jsonb_array_elements(case when jsonb_typeof(item->'assignments') = 'array' then item->'assignments' else '[]'::jsonb end) assignment
      group by assignment->>'id' having count(*) > 1
    )
    or exists (
      select 1
      from jsonb_array_elements(p_payload) item
      cross join lateral jsonb_array_elements(case when jsonb_typeof(item->'assignments') = 'array' then item->'assignments' else '[]'::jsonb end) assignment
      where (item->>'startDate')::date > (item->>'endDate')::date
        or (assignment->>'segmentStart')::date > (assignment->>'segmentEnd')::date
        or (assignment->>'segmentStart')::date < (item->>'startDate')::date
        or (assignment->>'segmentEnd')::date > (item->>'endDate')::date
    ) then
    return query select 'INVALID_STATE'::text, null::timestamptz;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('work-calendar:' || p_workspace_id, 0));
  select updated_at into v_current
  from public.app_state
  where id = v_id
  for update;

  if found and (p_expected_revision is null or v_current <> p_expected_revision) then
    return query select 'REVISION_MISMATCH'::text, v_current;
    return;
  end if;
  if not found and p_expected_revision is not null then
    return query select 'REVISION_MISMATCH'::text, null::timestamptz;
    return;
  end if;
  v_next := case
    when v_current is null then clock_timestamp()
    else greatest(clock_timestamp(), v_current + interval '1 microsecond')
  end;

  delete from public.schedule_projects where workspace_id = p_workspace_id;

  insert into public.schedule_projects
    (workspace_id, project_id, project_payload, start_date, end_date)
  select p_workspace_id, item->>'id', item - 'assignments',
    (item->>'startDate')::date, (item->>'endDate')::date
  from jsonb_array_elements(p_payload) item;

  insert into public.schedule_shifts
    (workspace_id, shift_id, project_id, person_id, role, trade_tag,
     start_date, end_date, note, updated_at)
  select p_workspace_id, assignment->>'id', item->>'id',
    assignment->>'personId', assignment->>'role', coalesce(assignment->>'trade', ''),
    (assignment->>'segmentStart')::date, (assignment->>'segmentEnd')::date,
    coalesce(assignment->>'note', ''), v_next
  from jsonb_array_elements(p_payload) item
  cross join lateral jsonb_array_elements(coalesce(item->'assignments', '[]'::jsonb)) assignment;

  v_canonical := public.work_calendar_schedule_snapshot(p_workspace_id);
  insert into public.app_state (id, payload, updated_at)
  values (v_id, v_canonical, v_next)
  on conflict (id) do update
    set payload = excluded.payload, updated_at = excluded.updated_at;

  insert into public.app_state_history (state_id, payload, created_at)
  values (v_id, v_canonical, v_next);

  insert into public.schedule_revisions (workspace_id, revision, updated_at)
  values (p_workspace_id, v_next, v_next)
  on conflict (workspace_id) do update
    set revision = excluded.revision, updated_at = excluded.updated_at;

  return query select 'OK'::text, v_next;
exception
  when exclusion_violation then
    return query select 'SCHEDULING_CONFLICT'::text, v_current;
  when check_violation or unique_violation or invalid_datetime_format or datetime_field_overflow then
    return query select 'INVALID_STATE'::text, v_current;
end;
$$;

revoke all on function public.apply_work_calendar_project_state(text, timestamptz, jsonb) from public;
grant execute on function public.apply_work_calendar_project_state(text, timestamptz, jsonb) to service_role;

create or replace function public.apply_schedule_patch(
  p_workspace_id text, p_expected_revision timestamptz, p_patches jsonb,
  p_dry_run boolean default false
) returns table(status text, revision timestamptz, applied jsonb)
language plpgsql security definer set search_path = public as $$
declare
  v_current timestamptz; v_next timestamptz; v_patch jsonb;
  v_shift public.schedule_shifts%rowtype; v_old jsonb; v_new jsonb;
  v_new_person text; v_new_start date; v_new_end date; v_staff jsonb;
  v_project public.schedule_projects%rowtype; v_applied jsonb := '[]'::jsonb;
  v_status text := 'OK';
begin
  if p_workspace_id is null or btrim(p_workspace_id) = '' or p_patches is null
    or jsonb_typeof(p_patches) <> 'array' then
    return query select 'INVALID_PATCH'::text, null::timestamptz, '[]'::jsonb;
    return;
  end if;
  if jsonb_array_length(p_patches) = 0 or jsonb_array_length(p_patches) > 20 then
    return query select 'INVALID_PATCH'::text, null::timestamptz, '[]'::jsonb;
    return;
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_patches) item
    group by item->>'shift_id' having count(*) > 1 or item->>'shift_id' is null
  ) then
    return query select 'INVALID_PATCH'::text, null::timestamptz, '[]'::jsonb;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('work-calendar:' || p_workspace_id, 0));
  begin
    insert into public.schedule_revisions (workspace_id)
    values (p_workspace_id) on conflict do nothing;
    select sr.revision into v_current
    from public.schedule_revisions sr
    where sr.workspace_id = p_workspace_id
    for update;
    if v_current is distinct from p_expected_revision then
      v_status := 'REVISION_MISMATCH';
      raise exception using errcode = 'WC001';
    end if;
    select payload into v_staff from public.app_state where id = p_workspace_id || ':staff';

    for v_patch in select value from jsonb_array_elements(p_patches) loop
      if not (v_patch ? 'action' and v_patch ? 'shift_id' and v_patch ? 'old' and v_patch ? 'new')
        or jsonb_typeof(v_patch->'old') <> 'object'
        or jsonb_typeof(v_patch->'new') <> 'object' then
        v_status := 'INVALID_PATCH'; raise exception using errcode = 'WC001';
      end if;
      select * into v_shift from public.schedule_shifts
      where workspace_id = p_workspace_id and shift_id = v_patch->>'shift_id'
      for update;
      if not found then
        v_status := 'SHIFT_NOT_FOUND'; raise exception using errcode = 'WC001';
      end if;
      v_old := v_patch->'old'; v_new := v_patch->'new';
      if coalesce(v_old->>'person_id', '') <> v_shift.person_id
        or coalesce(v_old->>'role', '') <> v_shift.role
        or coalesce(v_old->>'trade_tag', '') <> v_shift.trade_tag
        or coalesce(v_old->>'start_date', '') <> to_char(v_shift.start_date, 'YYYY-MM-DD')
        or coalesce(v_old->>'end_date', '') <> to_char(v_shift.end_date, 'YYYY-MM-DD') then
        v_status := 'PATCH_PRECONDITION_FAILED'; raise exception using errcode = 'WC001';
      end if;

      if v_patch->>'action' = 'replace_assignee' then
        v_new_person := nullif(v_new->>'person_id', '');
        if v_new_person is null then
          v_status := 'INVALID_PATCH'; raise exception using errcode = 'WC001';
        end if;
        if not exists (
          select 1
          from jsonb_array_elements(coalesce(v_staff ->
            (case when v_shift.role = 'manager' then 'managers' else 'workers' end), '[]'::jsonb)) person
          where person->>'id' = v_new_person
            and (v_shift.role = 'manager' or person->>'tradeTag' = v_shift.trade_tag)
        ) then
          v_status := 'PERSON_OR_TRADE_INVALID'; raise exception using errcode = 'WC001';
        end if;
        update public.schedule_shifts
        set person_id = v_new_person, updated_at = clock_timestamp()
        where workspace_id = p_workspace_id and shift_id = v_shift.shift_id;
        v_applied := v_applied || jsonb_build_array(jsonb_build_object(
          'action', 'replace_assignee', 'shift_id', v_shift.shift_id,
          'old_person_id', v_shift.person_id, 'new_person_id', v_new_person));
      elsif v_patch->>'action' = 'update_window' then
        if coalesce(v_new->>'start_date', '') !~ '^\d{4}-\d{2}-\d{2}$'
          or coalesce(v_new->>'end_date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
          v_status := 'INVALID_PATCH'; raise exception using errcode = 'WC001';
        end if;
        v_new_start := (v_new->>'start_date')::date;
        v_new_end := (v_new->>'end_date')::date;
        select * into v_project from public.schedule_projects
        where workspace_id = p_workspace_id and project_id = v_shift.project_id;
        if v_new_start > v_new_end or v_new_start < v_project.start_date
          or v_new_end > v_project.end_date then
          v_status := 'INVALID_PATCH'; raise exception using errcode = 'WC001';
        end if;
        update public.schedule_shifts
        set start_date = v_new_start, end_date = v_new_end, updated_at = clock_timestamp()
        where workspace_id = p_workspace_id and shift_id = v_shift.shift_id;
        v_applied := v_applied || jsonb_build_array(jsonb_build_object(
          'action', 'update_window', 'shift_id', v_shift.shift_id));
      elsif v_patch->>'action' = 'cancel_shift' then
        delete from public.schedule_shifts
        where workspace_id = p_workspace_id and shift_id = v_shift.shift_id;
        v_applied := v_applied || jsonb_build_array(jsonb_build_object(
          'action', 'cancel_shift', 'shift_id', v_shift.shift_id));
      else
        v_status := 'INVALID_PATCH'; raise exception using errcode = 'WC001';
      end if;
    end loop;

    if p_dry_run then
      raise exception using errcode = 'WC002';
    end if;
    v_next := greatest(clock_timestamp(), v_current + interval '1 microsecond');
    update public.schedule_revisions
    set revision = v_next, updated_at = v_next
    where workspace_id = p_workspace_id;
    insert into public.app_state (id, payload, updated_at)
    values (p_workspace_id || ':projects', public.work_calendar_schedule_snapshot(p_workspace_id), v_next)
    on conflict (id) do update
      set payload = excluded.payload, updated_at = excluded.updated_at;
    insert into public.app_state_history (state_id, payload, created_at)
    values (p_workspace_id || ':projects', public.work_calendar_schedule_snapshot(p_workspace_id), v_next);
  exception
    when sqlstate 'WC001' then null;
    when sqlstate 'WC002' then null;
    when exclusion_violation then v_status := 'SCHEDULING_CONFLICT';
    when invalid_datetime_format or datetime_field_overflow then v_status := 'INVALID_PATCH';
  end;

  if v_status <> 'OK' then
    return query select v_status, v_current, '[]'::jsonb;
    return;
  elsif p_dry_run then
    return query select 'OK'::text, v_current, v_applied;
    return;
  end if;
  return query select 'OK'::text, v_next, v_applied;
  return;
end;
$$;

revoke all on function public.apply_schedule_patch(text, timestamptz, jsonb, boolean) from public;
grant execute on function public.apply_schedule_patch(text, timestamptz, jsonb, boolean) to service_role;

-- 旧接口可能已留下两份不一致的数据；迁移时以工单快照为准重建班次。
do $$
declare
  v_state record;
  v_status text;
begin
  for v_state in
    select left(id, length(id) - length(':projects')) as workspace_id, payload, updated_at
    from public.app_state
    where id like '%:projects' and length(id) > length(':projects')
  loop
    select result.status into v_status
    from public.apply_work_calendar_project_state(
      v_state.workspace_id, v_state.updated_at, v_state.payload
    ) result;
    if v_status is distinct from 'OK' then
      raise exception 'Existing workspace % cannot be reconciled: %', v_state.workspace_id, v_status;
    end if;
  end loop;
end;
$$;
