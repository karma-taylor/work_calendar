do $$
declare
  v_workspace text := 'db-atomic-test';
  v_revision timestamptz;
  v_result record;
  v_payload jsonb;
begin
  delete from public.work_calendar_members where email = 'db-atomic-default-viewer@example.invalid';
  insert into public.work_calendar_members(email) values ('db-atomic-default-viewer@example.invalid');
  if (select role from public.work_calendar_members where email = 'db-atomic-default-viewer@example.invalid') <> 'viewer' then
    raise exception 'new member default role is not viewer';
  end if;

  delete from public.app_state_history where state_id like v_workspace || ':%';
  delete from public.app_state where id like v_workspace || ':%';
  delete from public.schedule_projects where workspace_id = v_workspace;
  delete from public.schedule_revisions where workspace_id = v_workspace;

  select * into v_result from public.apply_work_calendar_project_state(v_workspace, null, null);
  if v_result.status <> 'INVALID_STATE' then raise exception 'null project payload was accepted'; end if;
  select * into v_result from public.apply_work_calendar_project_state(v_workspace, null, 'null'::jsonb);
  if v_result.status <> 'INVALID_STATE' then raise exception 'JSON null project payload was accepted'; end if;
  select * into v_result from public.apply_work_calendar_project_state(v_workspace, null,
    '[{"id":"invalid-range","startDate":"2026-10-02","endDate":"2026-10-01","assignments":[]}]'::jsonb);
  if v_result.status <> 'INVALID_STATE' then raise exception 'invalid project range was accepted'; end if;
  select * into v_result from public.apply_work_calendar_project_state(v_workspace, null,
    '[{"id":"legacy-without-shifts","startDate":"2026-10-01","endDate":"2026-10-02","managerIds":["person-a"]}]'::jsonb);
  if v_result.status <> 'INVALID_STATE' then raise exception 'legacy project without shifts could erase assignments'; end if;
  if exists (select 1 from public.app_state where id = v_workspace || ':projects') then raise exception 'invalid state was partially committed'; end if;
  select * into v_result from public.apply_schedule_patch(v_workspace, null, null, false);
  if v_result.status <> 'INVALID_PATCH' then raise exception 'null patch payload was accepted'; end if;

  insert into public.app_state(id, payload) values (
    v_workspace || ':staff',
    '{"managers":[],"workers":[{"id":"person-a","tradeTag":"electric"},{"id":"person-b","tradeTag":"electric"},{"id":"person-c","tradeTag":"electric"}]}'::jsonb
  );

  select * into v_result from public.apply_work_calendar_project_state(
    v_workspace, null,
    '[{"id":"project-db-atomic","name":"A","startDate":"2026-10-01","endDate":"2026-10-31","assignments":[{"id":"shift-db-atomic-a","personId":"person-a","role":"worker","trade":"electric","segmentStart":"2026-10-01","segmentEnd":"2026-10-02"},{"id":"shift-db-atomic-b","personId":"person-b","role":"worker","trade":"electric","segmentStart":"2026-10-03","segmentEnd":"2026-10-04"}]}]'::jsonb
  );
  if v_result.status <> 'OK' then raise exception 'initial sync failed: %', v_result.status; end if;
  v_revision := v_result.revision;
  select payload into v_payload from public.app_state where id = v_workspace || ':projects';
  select * into v_result from public.apply_work_calendar_project_state(v_workspace, v_revision, v_payload);
  if v_result.status <> 'OK' or v_result.revision <= v_revision then raise exception 'full sync revision did not increase'; end if;
  select * into v_result from public.apply_work_calendar_project_state(v_workspace, v_revision, v_payload);
  if v_result.status <> 'REVISION_MISMATCH' then raise exception 'stale full sync revision was accepted'; end if;
  v_revision := v_result.revision;

  select * into v_result from public.apply_schedule_patch(v_workspace, v_revision - interval '1 microsecond',
    '[{"action":"cancel_shift","shift_id":"shift-db-atomic-a","old":{"person_id":"person-a","role":"worker","trade_tag":"electric","start_date":"2026-10-01","end_date":"2026-10-02"},"new":{}}]'::jsonb, false);
  if v_result.status <> 'REVISION_MISMATCH' then raise exception 'stale patch revision was accepted'; end if;
  if (select count(*) from public.schedule_shifts where workspace_id = v_workspace) <> 2 then raise exception 'stale patch changed rows'; end if;

  update public.schedule_shifts set person_id = 'person-c'
  where workspace_id = v_workspace and shift_id = 'shift-db-atomic-a';
  select payload into v_payload from public.app_state where id = v_workspace || ':projects';
  select * into v_result from public.apply_work_calendar_project_state(v_workspace, v_revision, v_payload);
  if v_result.status <> 'OK' or
    (select person_id from public.schedule_shifts where workspace_id = v_workspace and shift_id = 'shift-db-atomic-a') <> 'person-a' then
    raise exception 'full sync did not reconcile divergent shift rows';
  end if;
  v_revision := v_result.revision;

  -- 第二条修改失败时，第一条修改必须回滚。
  select * into v_result from public.apply_schedule_patch(v_workspace, v_revision,
    '[{"action":"replace_assignee","shift_id":"shift-db-atomic-a","old":{"person_id":"person-a","role":"worker","trade_tag":"electric","start_date":"2026-10-01","end_date":"2026-10-02"},"new":{"person_id":"person-c"}},{"action":"update_window","shift_id":"shift-db-atomic-b","old":{"person_id":"wrong","role":"worker","trade_tag":"electric","start_date":"2026-10-03","end_date":"2026-10-04"},"new":{"start_date":"2026-10-05","end_date":"2026-10-06"}}]'::jsonb, false);
  if v_result.status <> 'PATCH_PRECONDITION_FAILED' then raise exception 'unexpected patch status: %', v_result.status; end if;
  if (select person_id from public.schedule_shifts where workspace_id = v_workspace and shift_id = 'shift-db-atomic-a') <> 'person-a' then raise exception 'failed patch was partially committed'; end if;
  if (select revision from public.schedule_revisions where workspace_id = v_workspace) <> v_revision then raise exception 'failed patch changed revision'; end if;

  -- 预览应模拟整组修改，但不留下任何写入。
  select * into v_result from public.apply_schedule_patch(v_workspace, v_revision,
    '[{"action":"replace_assignee","shift_id":"shift-db-atomic-a","old":{"person_id":"person-a","role":"worker","trade_tag":"electric","start_date":"2026-10-01","end_date":"2026-10-02"},"new":{"person_id":"person-c"}},{"action":"replace_assignee","shift_id":"shift-db-atomic-b","old":{"person_id":"person-b","role":"worker","trade_tag":"electric","start_date":"2026-10-03","end_date":"2026-10-04"},"new":{"person_id":"person-a"}}]'::jsonb, true);
  if v_result.status <> 'OK' or jsonb_array_length(v_result.applied) <> 2 then raise exception 'dry-run did not simulate the whole patch'; end if;
  if exists (select 1 from public.schedule_shifts where workspace_id = v_workspace and ((shift_id = 'shift-db-atomic-a' and person_id <> 'person-a') or (shift_id = 'shift-db-atomic-b' and person_id <> 'person-b'))) then raise exception 'dry-run persisted changes'; end if;
  if (select revision from public.schedule_revisions where workspace_id = v_workspace) <> v_revision then raise exception 'dry-run changed revision'; end if;

  -- 整单同步失败时，工单状态和班次行都不能改变。
  select payload into v_payload from public.app_state where id = v_workspace || ':projects';
  select * into v_result from public.apply_work_calendar_project_state(v_workspace, v_revision,
    '[{"id":"project-db-atomic-conflict","name":"B","startDate":"2026-10-01","endDate":"2026-10-31","assignments":[{"id":"shift-db-atomic-c","personId":"person-a","role":"worker","trade":"electric","segmentStart":"2026-10-01","segmentEnd":"2026-10-05"},{"id":"shift-db-atomic-d","personId":"person-a","role":"worker","trade":"electric","segmentStart":"2026-10-04","segmentEnd":"2026-10-06"}]}]'::jsonb);
  if v_result.status <> 'SCHEDULING_CONFLICT' then raise exception 'unexpected sync status: %', v_result.status; end if;
  if (select payload from public.app_state where id = v_workspace || ':projects') <> v_payload then raise exception 'failed sync changed app_state'; end if;
  if (select count(*) from public.schedule_shifts where workspace_id = v_workspace) <> 2 then raise exception 'failed sync changed normalized rows'; end if;

  -- 改派和取消后，兼容字段必须从当前班次重新生成。
  select * into v_result from public.apply_schedule_patch(v_workspace, v_revision,
    '[{"action":"replace_assignee","shift_id":"shift-db-atomic-a","old":{"person_id":"person-a","role":"worker","trade_tag":"electric","start_date":"2026-10-01","end_date":"2026-10-02"},"new":{"person_id":"person-c"}}]'::jsonb, false);
  if v_result.status <> 'OK' then raise exception 'replacement failed: %', v_result.status; end if;
  if v_result.revision <= v_revision then raise exception 'patch revision did not increase'; end if;
  v_revision := v_result.revision;
  select payload into v_payload from public.app_state where id = v_workspace || ':projects';
  if v_payload #> '{0,workerIds}' <> '["person-b","person-c"]'::jsonb
    or v_payload #> '{0,managerIds}' <> '[]'::jsonb
    or v_payload #>> '{0,workerEnabled}' <> 'true'
    or v_payload #>> '{0,managerEnabled}' <> 'false' then
    raise exception 'replacement left stale compatibility fields: %', v_payload;
  end if;

  select * into v_result from public.apply_schedule_patch(v_workspace, v_revision,
    '[{"action":"cancel_shift","shift_id":"shift-db-atomic-b","old":{"person_id":"person-b","role":"worker","trade_tag":"electric","start_date":"2026-10-03","end_date":"2026-10-04"},"new":{}}]'::jsonb, false);
  if v_result.status <> 'OK' then raise exception 'cancellation failed: %', v_result.status; end if;
  v_revision := v_result.revision;
  select payload into v_payload from public.app_state where id = v_workspace || ':projects';
  if v_payload #> '{0,workerIds}' <> '["person-c"]'::jsonb
    or jsonb_array_length(v_payload #> '{0,assignments}') <> 1
    or v_payload #>> '{0,workerEnabled}' <> 'true' then
    raise exception 'cancellation left stale compatibility fields: %', v_payload;
  end if;

  select * into v_result from public.apply_schedule_patch(v_workspace, v_revision,
    '[{"action":"cancel_shift","shift_id":"shift-db-atomic-a","old":{"person_id":"person-c","role":"worker","trade_tag":"electric","start_date":"2026-10-01","end_date":"2026-10-02"},"new":{}}]'::jsonb, false);
  if v_result.status <> 'OK' then raise exception 'last cancellation failed: %', v_result.status; end if;
  select payload into v_payload from public.app_state where id = v_workspace || ':projects';
  if v_payload #> '{0,workerIds}' <> '[]'::jsonb
    or v_payload #> '{0,assignments}' <> '[]'::jsonb
    or v_payload #>> '{0,workerEnabled}' <> 'false' then
    raise exception 'last cancellation left stale compatibility fields: %', v_payload;
  end if;
end;
$$;
