-- 企业版隔离模型。旧接口在工作区激活前继续使用旧表；激活后由门禁拒绝旧写入。
create extension if not exists btree_gist;

create table public.wc_v2_gate (
  workspace_id text primary key,
  active boolean not null default false,
  activated_at timestamptz
);
create table public.wc_v2_teams (
  workspace_id text not null,
  id text not null,
  name text not null,
  primary key (workspace_id, id)
);
create table public.wc_v2_trades (
  workspace_id text not null,
  id text not null,
  name text not null,
  primary key (workspace_id, id)
);
create table public.wc_v2_people (
  workspace_id text not null,
  person_id text not null,
  employee_no text not null,
  alias text not null,
  category text not null check (category in ('manager','worker')),
  trade_id text,
  team_id text not null,
  is_active boolean not null default true,
  primary key (workspace_id, person_id),
  unique (workspace_id, employee_no),
  foreign key (workspace_id, team_id) references public.wc_v2_teams(workspace_id, id),
  foreign key (workspace_id, trade_id) references public.wc_v2_trades(workspace_id, id)
);
create table public.wc_v2_members (
  workspace_id text not null,
  user_id uuid not null,
  role text not null check (role in ('worker','supervisor','project_manager','system_admin')),
  team_id text,
  person_id text,
  is_active boolean not null default true,
  primary key (workspace_id, user_id),
  foreign key (workspace_id, team_id) references public.wc_v2_teams(workspace_id, id),
  foreign key (workspace_id, person_id) references public.wc_v2_people(workspace_id, person_id),
  check ((role = 'worker' and person_id is not null) or role <> 'worker'),
  check ((role = 'supervisor' and team_id is not null) or role <> 'supervisor')
);
create table public.wc_v2_import_rows (
  workspace_id text not null,
  batch_id uuid not null,
  row_no integer not null check (row_no > 0),
  employee_no text,
  alias text not null,
  category text not null check (category in ('manager','worker')),
  trade_id text,
  team_id text,
  legacy_person_id text,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','merged','created','rejected')),
  resolved_person_id text,
  created_at timestamptz not null default now(),
  primary key (workspace_id, batch_id, row_no),
  foreign key (workspace_id, resolved_person_id) references public.wc_v2_people(workspace_id, person_id)
);
create unique index wc_v2_legacy_resolution_unique on public.wc_v2_import_rows(workspace_id, legacy_person_id)
  where legacy_person_id is not null;
create table public.wc_v2_orders (
  workspace_id text not null,
  id text not null,
  name text not null,
  team_id text not null,
  order_type text not null check (order_type in ('standard','csi_inspection')),
  start_date date not null,
  end_date date not null,
  status text not null default 'draft' check (status in ('draft','published','locked')),
  revision integer not null default 1,
  locked_at timestamptz,
  primary key (workspace_id, id),
  foreign key (workspace_id, team_id) references public.wc_v2_teams(workspace_id, id),
  check (start_date <= end_date)
);
create table public.wc_v2_assignments (
  workspace_id text not null,
  id text not null,
  order_id text not null,
  person_id text not null,
  role text not null check (role in ('manager','worker')),
  trade_id text,
  start_date date not null,
  end_date date not null,
  status text not null default 'active' check (status in ('active','void')),
  supersedes_id text,
  created_at timestamptz not null default now(),
  primary key (workspace_id, id),
  foreign key (workspace_id, order_id) references public.wc_v2_orders(workspace_id, id),
  foreign key (workspace_id, person_id) references public.wc_v2_people(workspace_id, person_id),
  check (start_date <= end_date)
);
create table public.wc_v2_active_reservations (
  workspace_id text not null,
  assignment_id text not null,
  person_id text not null,
  start_date date not null,
  end_date date not null,
  primary key (workspace_id, assignment_id),
  foreign key (workspace_id, assignment_id) references public.wc_v2_assignments(workspace_id, id),
  check (start_date <= end_date),
  constraint wc_v2_person_no_overlap exclude using gist (
    workspace_id with =, person_id with =, daterange(start_date, end_date, '[]') with &&
  )
);
create table public.wc_v2_changes (
  workspace_id text not null,
  id uuid not null default gen_random_uuid(),
  order_id text not null,
  assignment_id text not null,
  kind text not null check (kind in ('exit_days','reassign')),
  start_date date not null,
  end_date date not null,
  new_person_id text,
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_by uuid not null,
  reviewed_by uuid,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  primary key (workspace_id, id),
  foreign key (workspace_id, order_id) references public.wc_v2_orders(workspace_id, id),
  foreign key (workspace_id, assignment_id) references public.wc_v2_assignments(workspace_id, id),
  check (start_date <= end_date)
);
create table public.wc_v2_audit (
  workspace_id text not null,
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default clock_timestamp(),
  actor_user_id uuid not null,
  operation text not null,
  order_id text,
  reason text,
  before_state jsonb,
  after_state jsonb
);
create table public.wc_v2_lock_notes (
  workspace_id text not null,
  id bigint generated always as identity primary key,
  order_id text not null,
  author_user_id uuid not null,
  note text not null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, order_id) references public.wc_v2_orders(workspace_id, id)
);
create table public.wc_v2_staffing_rules (
  workspace_id text not null,
  team_id text not null,
  trade_id text not null,
  minimum_count integer not null check (minimum_count between 0 and 100),
  primary key (workspace_id, team_id, trade_id),
  foreign key (workspace_id, team_id) references public.wc_v2_teams(workspace_id, id),
  foreign key (workspace_id, trade_id) references public.wc_v2_trades(workspace_id, id)
);

-- 浏览器只经受控接口访问；禁止客户端绕过状态机直接改表。
do $$ declare v_table text; begin
  foreach v_table in array array['wc_v2_gate','wc_v2_teams','wc_v2_trades','wc_v2_people',
    'wc_v2_members','wc_v2_import_rows','wc_v2_orders','wc_v2_assignments',
    'wc_v2_active_reservations','wc_v2_changes','wc_v2_audit','wc_v2_lock_notes',
    'wc_v2_staffing_rules'] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('revoke all on table public.%I from anon, authenticated', v_table);
  end loop;
end $$;
revoke update, delete on public.wc_v2_audit from public, anon, authenticated, service_role;
grant select on public.wc_v2_members to service_role;

create or replace function public.work_calendar_v2_is_active(p_workspace_id text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select active from public.wc_v2_gate where workspace_id = p_workspace_id), false)
$$;
revoke all on function public.work_calendar_v2_is_active(text) from public;
grant execute on function public.work_calendar_v2_is_active(text) to service_role;

-- 激活后的旧表禁止被仍在执行中的旧请求写入。
create or replace function public.wc_v2_legacy_write_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_workspace text;
begin
  if tg_table_name = 'app_state' then
    v_workspace := split_part(coalesce(new.id, old.id), ':', 1);
  else
    v_workspace := coalesce(new.workspace_id, old.workspace_id);
  end if;
  if public.work_calendar_v2_is_active(v_workspace) then
    raise exception using errcode = 'WC410', message = 'LEGACY_API_DISABLED';
  end if;
  return coalesce(new, old);
end $$;
create trigger wc_v2_guard_app_state before insert or update or delete on public.app_state
  for each row execute function public.wc_v2_legacy_write_guard();
create trigger wc_v2_guard_schedule_projects before insert or update or delete on public.schedule_projects
  for each row execute function public.wc_v2_legacy_write_guard();
create trigger wc_v2_guard_schedule_shifts before insert or update or delete on public.schedule_shifts
  for each row execute function public.wc_v2_legacy_write_guard();

-- 所有企业版命令都在一个数据库调用中完成，失败时回滚本次调用的全部写入。
create or replace function public.work_calendar_v2_command(
  p_workspace_id text, p_actor_user_id uuid, p_command text, p_body jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_actor public.wc_v2_members%rowtype;
  v_order public.wc_v2_orders%rowtype;
  v_assignment public.wc_v2_assignments%rowtype;
  v_change public.wc_v2_changes%rowtype;
  v_person public.wc_v2_people%rowtype;
  v_legacy_project public.schedule_projects%rowtype;
  v_legacy_shift public.schedule_shifts%rowtype;
  v_item jsonb;
  v_batch uuid;
  v_id text;
  v_new_id text;
  v_employee text;
  v_alias text;
  v_team text;
  v_trade text;
  v_before jsonb;
  v_after jsonb;
  v_count integer := 0;
  v_day date;
  v_expected integer;
  v_start date;
  v_end date;
  v_reason text;
  v_seen_employee text[] := '{}';
  v_warnings jsonb;
begin
  if p_workspace_id is null or p_workspace_id = '' or p_actor_user_id is null or p_body is null
    or jsonb_typeof(p_body) <> 'object' then
    return jsonb_build_object('status','INVALID_REQUEST');
  end if;
  select * into v_actor from public.wc_v2_members
   where workspace_id = p_workspace_id and user_id = p_actor_user_id and is_active;
  if not found then return jsonb_build_object('status','FORBIDDEN'); end if;
  if p_command not in ('activate','prepare_legacy','import_roster','resolve_import','provision_team','provision_trade','provision_member')
    and not public.work_calendar_v2_is_active(p_workspace_id) then
    return jsonb_build_object('status','NOT_ACTIVE');
  end if;

  if p_command = 'set_staffing_rule' then
    if v_actor.role <> 'project_manager' then return jsonb_build_object('status','FORBIDDEN'); end if;
    v_team := p_body->>'teamId'; v_trade := p_body->>'tradeId';
    if nullif(v_team,'') is null or nullif(v_trade,'') is null
      or coalesce(p_body->>'minimumCount','') !~ '^([0-9]|[1-9][0-9]|100)$' then
      return jsonb_build_object('status','INVALID_RULE'); end if;
    insert into public.wc_v2_staffing_rules(workspace_id,team_id,trade_id,minimum_count)
      values (p_workspace_id,v_team,v_trade,(p_body->>'minimumCount')::integer)
      on conflict (workspace_id,team_id,trade_id) do update
        set minimum_count=excluded.minimum_count;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,after_state)
      values (p_workspace_id,p_actor_user_id,'set_staffing_rule',p_body);
    return jsonb_build_object('status','OK');
  elsif p_command = 'deactivate_member' then
    if v_actor.role<>'system_admin'
      or coalesce(p_body->>'userId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return jsonb_build_object('status','FORBIDDEN_OR_INVALID'); end if;
    if (p_body->>'userId')::uuid=p_actor_user_id then
      return jsonb_build_object('status','FORBIDDEN'); end if;
    update public.wc_v2_members set is_active=false where workspace_id=p_workspace_id
      and user_id=(p_body->>'userId')::uuid and is_active;
    if not found then return jsonb_build_object('status','MEMBER_NOT_FOUND'); end if;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,after_state)
      values (p_workspace_id,p_actor_user_id,'deactivate_member',p_body);
    return jsonb_build_object('status','OK');
  elsif p_command = 'provision_team' then
    if v_actor.role <> 'system_admin' then return jsonb_build_object('status','FORBIDDEN'); end if;
    if nullif(p_body->>'id','') is null or nullif(p_body->>'name','') is null
      then return jsonb_build_object('status','INVALID_REQUEST'); end if;
    insert into public.wc_v2_teams(workspace_id,id,name)
      values (p_workspace_id,p_body->>'id',p_body->>'name')
      on conflict (workspace_id,id) do update set name=excluded.name;
    return jsonb_build_object('status','OK');
  elsif p_command = 'provision_trade' then
    if v_actor.role <> 'system_admin' then return jsonb_build_object('status','FORBIDDEN'); end if;
    if nullif(p_body->>'id','') is null or nullif(p_body->>'name','') is null
      then return jsonb_build_object('status','INVALID_REQUEST'); end if;
    insert into public.wc_v2_trades(workspace_id,id,name)
      values (p_workspace_id,p_body->>'id',p_body->>'name')
      on conflict (workspace_id,id) do update set name=excluded.name;
    return jsonb_build_object('status','OK');
  elsif p_command = 'provision_member' then
    if v_actor.role <> 'system_admin' or p_body->>'role' not in
      ('worker','supervisor','project_manager','system_admin')
      then return jsonb_build_object('status','FORBIDDEN_OR_INVALID'); end if;
    if coalesce(p_body->>'userId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or (p_body->>'role'='worker' and nullif(p_body->>'personId','') is null)
      or (p_body->>'role'='supervisor' and nullif(p_body->>'teamId','') is null) then
      return jsonb_build_object('status','INVALID_MEMBER'); end if;
    insert into public.wc_v2_members(workspace_id,user_id,role,team_id,person_id,is_active)
    values (p_workspace_id,(p_body->>'userId')::uuid,p_body->>'role',
      nullif(p_body->>'teamId',''),nullif(p_body->>'personId',''),true)
    on conflict (workspace_id,user_id) do update set role=excluded.role,
      team_id=excluded.team_id,person_id=excluded.person_id,is_active=true;
    return jsonb_build_object('status','OK');
  elsif p_command = 'prepare_legacy' then
    if v_actor.role <> 'system_admin' or public.work_calendar_v2_is_active(p_workspace_id) then
      return jsonb_build_object('status','FORBIDDEN'); end if;
    v_batch := gen_random_uuid();
    for v_item in
      select person || jsonb_build_object('category',category) from public.app_state s,
        lateral (select value as person,'manager'::text as category from jsonb_array_elements(coalesce(s.payload->'managers','[]'::jsonb))
          union all select value,'worker' from jsonb_array_elements(coalesce(s.payload->'workers','[]'::jsonb))) people
      where s.id=p_workspace_id || ':staff'
    loop
      if nullif(v_item->>'id','') is null or nullif(v_item->>'name','') is null then
        return jsonb_build_object('status','INVALID_LEGACY_ROSTER'); end if;
      if not exists(select 1 from public.wc_v2_import_rows
        where workspace_id=p_workspace_id and legacy_person_id=v_item->>'id') then
        v_count := v_count+1;
        insert into public.wc_v2_import_rows(workspace_id,batch_id,row_no,alias,category,
          legacy_person_id,reason)
        values (p_workspace_id,v_batch,v_count,v_item->>'name',v_item->>'category',
          v_item->>'id','LEGACY_IDENTITY_REQUIRES_CONFIRMATION');
      end if;
    end loop;
    return jsonb_build_object('status','OK','batchId',v_batch,'rowCount',v_count);
  elsif p_command = 'import_roster' then
    if v_actor.role <> 'system_admin' or jsonb_typeof(p_body->'rows') <> 'array'
      or jsonb_array_length(p_body->'rows') > 200 then
      return jsonb_build_object('status','FORBIDDEN_OR_INVALID');
    end if;
    v_batch := gen_random_uuid();
    for v_item in select value from jsonb_array_elements(p_body->'rows') loop
      v_count := v_count + 1;
      v_employee := nullif(btrim(v_item->>'employeeNo'), '');
      v_alias := nullif(btrim(v_item->>'alias'), '');
      v_team := nullif(v_item->>'teamId', '');
      v_trade := nullif(v_item->>'tradeId', '');
      if v_alias is null or v_item->>'category' not in ('manager','worker') then
        raise exception using errcode='WC001', message='INVALID_ROSTER_ROW'; end if;
      if v_team is null or not exists(select 1 from public.wc_v2_teams where workspace_id=p_workspace_id and id=v_team)
        or (v_trade is not null and not exists(select 1 from public.wc_v2_trades where workspace_id=p_workspace_id and id=v_trade))
        or v_employee is null or v_employee = any(v_seen_employee) or exists (
        select 1 from public.wc_v2_people where workspace_id=p_workspace_id and alias=v_alias
          and employee_no is distinct from v_employee
      ) or exists (
        select 1 from public.wc_v2_people where workspace_id=p_workspace_id and employee_no=v_employee
          and (alias is distinct from v_alias or category is distinct from v_item->>'category'
            or team_id is distinct from v_team or trade_id is distinct from v_trade)
      ) then
        insert into public.wc_v2_import_rows(workspace_id,batch_id,row_no,employee_no,alias,category,team_id,trade_id,reason)
        values (p_workspace_id,v_batch,v_count,v_employee,v_alias,v_item->>'category',v_team,v_trade,
          case when v_team is null then 'MISSING_TEAM'
            when not exists(select 1 from public.wc_v2_teams where workspace_id=p_workspace_id and id=v_team) then 'UNKNOWN_TEAM'
            when v_employee is null then 'MISSING_EMPLOYEE_NO'
            when v_employee = any(v_seen_employee) then 'DUPLICATE_EMPLOYEE_NO_IN_BATCH'
            else 'IDENTITY_OR_ASSIGNMENT_CONFLICT' end);
      else
        insert into public.wc_v2_people(workspace_id,person_id,employee_no,alias,category,team_id,trade_id)
        values (p_workspace_id,'staff-' || replace(gen_random_uuid()::text,'-',''),v_employee,v_alias,v_item->>'category',v_team,v_trade)
        on conflict (workspace_id,employee_no) do update
          set alias=excluded.alias,category=excluded.category,team_id=excluded.team_id,trade_id=excluded.trade_id;
      end if;
      if v_employee is not null then v_seen_employee := array_append(v_seen_employee,v_employee); end if;
    end loop;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,after_state)
      values (p_workspace_id,p_actor_user_id,'import_roster',jsonb_build_object('batchId',v_batch,'rowCount',v_count));
    return jsonb_build_object('status','OK','batchId',v_batch,'rowCount',v_count);

  elsif p_command = 'resolve_import' then
    if v_actor.role <> 'system_admin' then return jsonb_build_object('status','FORBIDDEN'); end if;
    select to_jsonb(r) into v_item from public.wc_v2_import_rows r where workspace_id=p_workspace_id
      and batch_id=(p_body->>'batchId')::uuid and row_no=(p_body->>'rowNo')::integer
      and status='pending' for update;
    if not found then return jsonb_build_object('status','IMPORT_ROW_NOT_FOUND'); end if;
    if p_body->>'decision' = 'reject' then
      update public.wc_v2_import_rows set status='rejected' where workspace_id=p_workspace_id
        and batch_id=(p_body->>'batchId')::uuid and row_no=(p_body->>'rowNo')::integer;
    elsif p_body->>'decision' = 'merge' then
      v_id := p_body->>'personId';
      select * into v_person from public.wc_v2_people where workspace_id=p_workspace_id and person_id=v_id;
      if not found or v_person.category<>v_item->>'category' then
        raise exception using errcode='WC001',message='PERSON_OR_CATEGORY_INVALID'; end if;
      update public.wc_v2_import_rows set status='merged',resolved_person_id=v_id,
        team_id=v_person.team_id,trade_id=v_person.trade_id
      where workspace_id=p_workspace_id and batch_id=(p_body->>'batchId')::uuid and row_no=(p_body->>'rowNo')::integer;
    elsif p_body->>'decision' = 'create' then
      v_employee := nullif(btrim(p_body->>'employeeNo'),'');
      v_team := coalesce(nullif(p_body->>'teamId',''),nullif(v_item->>'team_id',''));
      v_trade := coalesce(nullif(p_body->>'tradeId',''),nullif(v_item->>'trade_id',''));
      if v_employee is null or v_team is null then
        raise exception using errcode='WC001',message='EMPLOYEE_NO_AND_TEAM_REQUIRED'; end if;
      v_id := 'staff-' || replace(gen_random_uuid()::text,'-','');
      insert into public.wc_v2_people(workspace_id,person_id,employee_no,alias,category,team_id,trade_id)
      values (p_workspace_id,v_id,v_employee,v_item->>'alias',v_item->>'category',v_team,v_trade);
      update public.wc_v2_import_rows set status='created',resolved_person_id=v_id,
        team_id=v_team,trade_id=v_trade
      where workspace_id=p_workspace_id and batch_id=(p_body->>'batchId')::uuid and row_no=(p_body->>'rowNo')::integer;
    else
      return jsonb_build_object('status','INVALID_DECISION');
    end if;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,after_state)
      values (p_workspace_id,p_actor_user_id,'resolve_import',p_body);
    return jsonb_build_object('status','OK','personId',v_id);

  elsif p_command = 'save_draft' then
    if v_actor.role not in ('supervisor','project_manager') then return jsonb_build_object('status','FORBIDDEN'); end if;
    v_item := p_body->'order';
    if jsonb_typeof(v_item) <> 'object' or jsonb_typeof(v_item->'assignments') <> 'array'
      or nullif(v_item->>'id','') is null or nullif(v_item->>'name','') is null
      or nullif(v_item->>'teamId','') is null or v_item->>'type' not in ('standard','csi_inspection')
      or jsonb_array_length(v_item->'assignments') > 100 then
      return jsonb_build_object('status','INVALID_DRAFT');
    end if;
    v_team := v_item->>'teamId';
    if v_actor.role='supervisor' and v_actor.team_id <> v_team then return jsonb_build_object('status','FORBIDDEN'); end if;
    if not exists(select 1 from public.wc_v2_teams where workspace_id=p_workspace_id and id=v_team)
      then return jsonb_build_object('status','TEAM_NOT_FOUND'); end if;
    v_start := (v_item->>'startDate')::date; v_end := (v_item->>'endDate')::date;
    if v_start > v_end then return jsonb_build_object('status','INVALID_DRAFT'); end if;
    select * into v_order from public.wc_v2_orders where workspace_id=p_workspace_id
      and id=v_item->>'id' for update;
    if found then
      if v_order.status <> 'draft' then return jsonb_build_object('status','ORDER_NOT_DRAFT'); end if;
      if v_actor.role='supervisor' and v_order.team_id<>v_actor.team_id then
        return jsonb_build_object('status','FORBIDDEN'); end if;
      if v_order.revision <> (p_body->>'expectedRevision')::integer then
        return jsonb_build_object('status','REVISION_MISMATCH','revision',v_order.revision);
      end if;
      update public.wc_v2_orders set name=v_item->>'name',team_id=v_team,order_type=v_item->>'type',
        start_date=v_start,end_date=v_end,revision=revision+1
        where workspace_id=p_workspace_id and id=v_order.id;
      delete from public.wc_v2_assignments where workspace_id=p_workspace_id and order_id=v_order.id;
    else
      insert into public.wc_v2_orders(workspace_id,id,name,team_id,order_type,start_date,end_date)
      values (p_workspace_id,v_item->>'id',v_item->>'name',v_team,v_item->>'type',v_start,v_end);
    end if;
    for v_item in select value from jsonb_array_elements((p_body->'order')->'assignments') loop
      v_start := (v_item->>'startDate')::date; v_end := (v_item->>'endDate')::date;
      if v_start > v_end or v_start < (p_body->'order'->>'startDate')::date
        or v_end > (p_body->'order'->>'endDate')::date or v_item->>'role' not in ('manager','worker')
        then raise exception using errcode='WC001',message='INVALID_ASSIGNMENT'; end if;
      select * into v_person from public.wc_v2_people where workspace_id=p_workspace_id
        and person_id=v_item->>'personId' and is_active;
      if not found or (v_item->>'role'='worker' and (v_person.category<>'worker'
        or v_person.trade_id is distinct from nullif(v_item->>'tradeId','')))
        or (v_item->>'role'='manager' and v_person.category<>'manager')
        or v_person.team_id<>v_team
        then raise exception using errcode='WC001',message='PERSON_OR_TRADE_INVALID'; end if;
      insert into public.wc_v2_assignments(workspace_id,id,order_id,person_id,role,trade_id,start_date,end_date)
      values (p_workspace_id,v_item->>'id',p_body->'order'->>'id',v_item->>'personId',
        v_item->>'role',nullif(v_item->>'tradeId',''),v_start,v_end);
    end loop;
    if exists(select 1 from public.wc_v2_assignments a join public.wc_v2_assignments b
      on a.workspace_id=b.workspace_id and a.order_id=b.order_id and a.person_id=b.person_id
      and a.id<b.id and daterange(a.start_date,a.end_date,'[]') && daterange(b.start_date,b.end_date,'[]')
      where a.workspace_id=p_workspace_id and a.order_id=p_body->'order'->>'id')
      then raise exception using errcode='WC001',message='DRAFT_SELF_OVERLAP'; end if;
    return jsonb_build_object('status','OK','revision',coalesce(v_order.revision+1,1));

  elsif p_command = 'publish' then
    v_id := p_body->>'orderId';
    select * into v_order from public.wc_v2_orders where workspace_id=p_workspace_id and id=v_id for update;
    if not found then return jsonb_build_object('status','ORDER_NOT_FOUND'); end if;
    if v_actor.role not in ('supervisor','project_manager') or
      (v_actor.role='supervisor' and v_actor.team_id<>v_order.team_id) then
      return jsonb_build_object('status','FORBIDDEN');
    end if;
    if v_order.status <> 'draft' then return jsonb_build_object('status','ORDER_NOT_DRAFT'); end if;
    if v_order.revision <> (p_body->>'expectedRevision')::integer then
      return jsonb_build_object('status','REVISION_MISMATCH','revision',v_order.revision);
    end if;
    if not exists(select 1 from public.wc_v2_assignments where workspace_id=p_workspace_id and order_id=v_id)
      then return jsonb_build_object('status','EMPTY_ORDER'); end if;
    if exists(select 1 from public.wc_v2_assignments a
      left join public.wc_v2_people p on p.workspace_id=a.workspace_id and p.person_id=a.person_id
      where a.workspace_id=p_workspace_id and a.order_id=v_id and a.status='active'
        and (p.person_id is null or not p.is_active or p.category<>a.role
          or (a.role='worker' and p.trade_id is distinct from a.trade_id))) then
      return jsonb_build_object('status','PERSON_OR_TRADE_INVALID'); end if;
    if v_order.order_type='csi_inspection' and exists (
      select 1 from generate_series(v_order.start_date,v_order.end_date,interval '1 day') d(day)
      where not exists (
        select 1 from public.wc_v2_assignments a where a.workspace_id=p_workspace_id
          and a.order_id=v_id and a.role='manager' and a.status='active'
          and a.start_date<=d.day::date and a.end_date>=d.day::date
      )
    ) then return jsonb_build_object('status','CSI_MANAGER_GAP'); end if;
    select coalesce(jsonb_agg(jsonb_build_object('date',day,'tradeId',trade_id,
      'count',actual_count,'minimumCount',minimum_count) order by day,trade_id),'[]'::jsonb)
      into v_warnings from (
      select d.day::date as day,r.trade_id,r.minimum_count,
        (select count(*)::integer from public.wc_v2_assignments a
          where a.workspace_id=p_workspace_id and a.order_id=v_id and a.status='active'
            and a.role='worker' and a.trade_id=r.trade_id
            and a.start_date<=d.day::date and a.end_date>=d.day::date) as actual_count
      from public.wc_v2_staffing_rules r
      cross join lateral generate_series(v_order.start_date,v_order.end_date,interval '1 day') d(day)
      where r.workspace_id=p_workspace_id and r.team_id=v_order.team_id and r.minimum_count>0
    ) daily where actual_count<minimum_count;
    if jsonb_array_length(v_warnings)>0 then
      v_reason := nullif(btrim(p_body->>'overrideReason'),'');
      if v_reason is null then
        return jsonb_build_object('status','STAFFING_WARNING','warnings',v_warnings); end if;
      if length(v_reason)>500 then return jsonb_build_object('status','INVALID_OVERRIDE_REASON'); end if;
    end if;
    insert into public.wc_v2_active_reservations(workspace_id,assignment_id,person_id,start_date,end_date)
      select workspace_id,id,person_id,start_date,end_date from public.wc_v2_assignments
      where workspace_id=p_workspace_id and order_id=v_id and status='active';
    update public.wc_v2_orders set status='published',revision=revision+1
      where workspace_id=p_workspace_id and id=v_id;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,order_id,reason,after_state)
      values (p_workspace_id,p_actor_user_id,'publish',v_id,v_reason,
        jsonb_build_object('order',(select to_jsonb(o) from public.wc_v2_orders o
          where o.workspace_id=p_workspace_id and o.id=v_id),'warnings',v_warnings));
    return jsonb_build_object('status','OK','revision',v_order.revision+1,'warnings',v_warnings);

  elsif p_command = 'request_change' then
    v_id := p_body->>'assignmentId';
    select * into v_assignment from public.wc_v2_assignments
      where workspace_id=p_workspace_id and id=v_id and status='active';
    if not found then return jsonb_build_object('status','ASSIGNMENT_NOT_FOUND'); end if;
    select * into v_order from public.wc_v2_orders where workspace_id=p_workspace_id and id=v_assignment.order_id;
    if v_order.status <> 'published' then return jsonb_build_object('status','ORDER_NOT_PUBLISHED'); end if;
    if v_order.revision is distinct from (p_body->>'expectedRevision')::integer then
      return jsonb_build_object('status','REVISION_MISMATCH','revision',v_order.revision); end if;
    if not ((v_actor.role='supervisor' and v_actor.team_id=v_order.team_id)
      or (v_actor.role='worker' and v_actor.person_id=v_assignment.person_id
        and p_body->>'kind'='exit_days')) then
      return jsonb_build_object('status','FORBIDDEN'); end if;
    v_start := (p_body->>'startDate')::date; v_end := (p_body->>'endDate')::date;
    v_reason := nullif(btrim(p_body->>'reason'),'');
    if v_reason is null or length(v_reason)>500 or v_start<v_assignment.start_date or v_end>v_assignment.end_date
      or v_start>v_end or p_body->>'kind' not in ('exit_days','reassign')
      then return jsonb_build_object('status','INVALID_CHANGE'); end if;
    if p_body->>'kind'='reassign' and (v_start<>v_assignment.start_date or v_end<>v_assignment.end_date
      or nullif(p_body->>'newPersonId','') is null) then
      return jsonb_build_object('status','INVALID_CHANGE'); end if;
    insert into public.wc_v2_changes(workspace_id,order_id,assignment_id,kind,start_date,end_date,
      new_person_id,reason,requested_by)
      values (p_workspace_id,v_order.id,v_assignment.id,p_body->>'kind',v_start,v_end,
        nullif(p_body->>'newPersonId',''),v_reason,p_actor_user_id)
      returning id::text into v_new_id;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,order_id,reason,after_state)
      values (p_workspace_id,p_actor_user_id,'request_change',v_order.id,v_reason,
        jsonb_build_object('changeId',v_new_id));
    return jsonb_build_object('status','OK','changeId',v_new_id);

  elsif p_command = 'approve_change' then
    if v_actor.role <> 'project_manager' then return jsonb_build_object('status','FORBIDDEN'); end if;
    select * into v_change from public.wc_v2_changes where workspace_id=p_workspace_id
      and id=(p_body->>'changeId')::uuid and status='pending' for update;
    if not found then return jsonb_build_object('status','CHANGE_NOT_FOUND'); end if;
    select * into v_order from public.wc_v2_orders where workspace_id=p_workspace_id
      and id=v_change.order_id for update;
    if v_order.status <> 'published' then return jsonb_build_object('status','ORDER_NOT_PUBLISHED'); end if;
    select * into v_assignment from public.wc_v2_assignments
      where workspace_id=p_workspace_id and id=v_change.assignment_id and status='active' for update;
    if not found then return jsonb_build_object('status','ASSIGNMENT_CHANGED'); end if;
    v_before := to_jsonb(v_assignment);
    delete from public.wc_v2_active_reservations where workspace_id=p_workspace_id
      and assignment_id=v_assignment.id;
    update public.wc_v2_assignments set status='void' where workspace_id=p_workspace_id
      and id=v_assignment.id;
    if v_change.kind='reassign' then
      select * into v_person from public.wc_v2_people where workspace_id=p_workspace_id
        and person_id=v_change.new_person_id and is_active;
      if not found or v_person.category<>v_assignment.role or v_person.team_id<>v_order.team_id
        or (v_assignment.role='worker' and v_person.trade_id is distinct from v_assignment.trade_id)
        then raise exception using errcode='WC001',message='PERSON_OR_TRADE_INVALID'; end if;
      v_new_id := 'shift-' || replace(gen_random_uuid()::text,'-','');
      insert into public.wc_v2_assignments(workspace_id,id,order_id,person_id,role,trade_id,
        start_date,end_date,supersedes_id)
      values (p_workspace_id,v_new_id,v_order.id,v_change.new_person_id,v_assignment.role,
        v_assignment.trade_id,v_assignment.start_date,v_assignment.end_date,v_assignment.id);
      insert into public.wc_v2_active_reservations(workspace_id,assignment_id,person_id,start_date,end_date)
      values (p_workspace_id,v_new_id,v_change.new_person_id,v_assignment.start_date,v_assignment.end_date);
    else
      if v_assignment.start_date<v_change.start_date then
        v_new_id := 'shift-' || replace(gen_random_uuid()::text,'-','');
        insert into public.wc_v2_assignments(workspace_id,id,order_id,person_id,role,trade_id,
          start_date,end_date,supersedes_id)
        values (p_workspace_id,v_new_id,v_order.id,v_assignment.person_id,v_assignment.role,
          v_assignment.trade_id,v_assignment.start_date,v_change.start_date-1,v_assignment.id);
        insert into public.wc_v2_active_reservations(workspace_id,assignment_id,person_id,start_date,end_date)
        values (p_workspace_id,v_new_id,v_assignment.person_id,v_assignment.start_date,v_change.start_date-1);
      end if;
      if v_change.end_date<v_assignment.end_date then
        v_new_id := 'shift-' || replace(gen_random_uuid()::text,'-','');
        insert into public.wc_v2_assignments(workspace_id,id,order_id,person_id,role,trade_id,
          start_date,end_date,supersedes_id)
        values (p_workspace_id,v_new_id,v_order.id,v_assignment.person_id,v_assignment.role,
          v_assignment.trade_id,v_change.end_date+1,v_assignment.end_date,v_assignment.id);
        insert into public.wc_v2_active_reservations(workspace_id,assignment_id,person_id,start_date,end_date)
        values (p_workspace_id,v_new_id,v_assignment.person_id,v_change.end_date+1,v_assignment.end_date);
      end if;
    end if;
    if v_order.order_type='csi_inspection' and exists (
      select 1 from generate_series(v_order.start_date,v_order.end_date,interval '1 day') d(day)
      where not exists(select 1 from public.wc_v2_assignments a where a.workspace_id=p_workspace_id
        and a.order_id=v_order.id and a.role='manager' and a.status='active'
        and a.start_date<=d.day::date and a.end_date>=d.day::date)
    ) then raise exception using errcode='WC001',message='CSI_MANAGER_GAP'; end if;
    update public.wc_v2_changes set status='approved',reviewed_by=p_actor_user_id,
      reviewed_at=clock_timestamp() where workspace_id=p_workspace_id and id=v_change.id;
    update public.wc_v2_orders set revision=revision+1 where workspace_id=p_workspace_id and id=v_order.id;
    select coalesce(jsonb_agg(to_jsonb(a)), '[]'::jsonb) into v_after
      from public.wc_v2_assignments a where a.workspace_id=p_workspace_id and a.supersedes_id=v_assignment.id;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,order_id,reason,before_state,after_state)
      values (p_workspace_id,p_actor_user_id,'approve_change',v_order.id,v_change.reason,v_before,v_after);
    return jsonb_build_object('status','OK','revision',v_order.revision+1);

  elsif p_command = 'lock' then
    if v_actor.role <> 'project_manager' or p_body->>'confirm' <> 'true'
      then return jsonb_build_object('status','FORBIDDEN_OR_UNCONFIRMED'); end if;
    v_id := p_body->>'orderId';
    select * into v_order from public.wc_v2_orders where workspace_id=p_workspace_id and id=v_id for update;
    if not found then return jsonb_build_object('status','ORDER_NOT_FOUND'); end if;
    if v_order.status <> 'published' then return jsonb_build_object('status','ORDER_NOT_PUBLISHED'); end if;
    if v_order.revision is distinct from (p_body->>'expectedRevision')::integer then
      return jsonb_build_object('status','REVISION_MISMATCH','revision',v_order.revision); end if;
    if exists(select 1 from public.wc_v2_changes where workspace_id=p_workspace_id
      and order_id=v_id and status='pending') then return jsonb_build_object('status','PENDING_CHANGES'); end if;
    update public.wc_v2_orders set status='locked',locked_at=clock_timestamp(),revision=revision+1
      where workspace_id=p_workspace_id and id=v_id;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,order_id,after_state)
      values (p_workspace_id,p_actor_user_id,'lock',v_id,jsonb_build_object('revision',v_order.revision+1));
    return jsonb_build_object('status','OK','revision',v_order.revision+1);

  elsif p_command = 'lock_note' then
    if v_actor.role <> 'project_manager' then return jsonb_build_object('status','FORBIDDEN'); end if;
    v_id := p_body->>'orderId'; v_reason := nullif(btrim(p_body->>'note'),'');
    if v_reason is null or length(v_reason)>1000 then return jsonb_build_object('status','INVALID_NOTE'); end if;
    if not exists(select 1 from public.wc_v2_orders where workspace_id=p_workspace_id and id=v_id and status='locked')
      then return jsonb_build_object('status','ORDER_NOT_LOCKED'); end if;
    insert into public.wc_v2_lock_notes(workspace_id,order_id,author_user_id,note)
      values (p_workspace_id,v_id,p_actor_user_id,v_reason);
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation,order_id,reason)
      values (p_workspace_id,p_actor_user_id,'lock_note',v_id,v_reason);
    return jsonb_build_object('status','OK');

  elsif p_command = 'activate' then
    if v_actor.role <> 'system_admin' then return jsonb_build_object('status','FORBIDDEN'); end if;
    lock table public.app_state, public.schedule_projects, public.schedule_shifts in share row exclusive mode;
    if public.work_calendar_v2_is_active(p_workspace_id) then
      return jsonb_build_object('status','ALREADY_ACTIVE'); end if;
    if exists(select 1 from public.schedule_shifts s where s.workspace_id=p_workspace_id
      and not exists(select 1 from public.wc_v2_import_rows r
        where r.workspace_id=s.workspace_id and r.legacy_person_id=s.person_id
          and r.status in ('merged','created') and r.resolved_person_id is not null)) then
      return jsonb_build_object('status','LEGACY_PERSON_UNRESOLVED'); end if;
    if exists(select 1 from public.schedule_projects p where p.workspace_id=p_workspace_id
      and not exists(select 1 from public.wc_v2_teams t where t.workspace_id=p_workspace_id
        and t.id=p_body->'projectTeams'->>p.project_id)) then
      return jsonb_build_object('status','LEGACY_PROJECT_TEAM_MISSING'); end if;
    if exists(select 1 from public.schedule_projects where workspace_id=p_workspace_id)
      and exists(select 1 from public.wc_v2_orders where workspace_id=p_workspace_id) then
      return jsonb_build_object('status','V2_ORDERS_ALREADY_EXIST'); end if;
    for v_legacy_project in select * from public.schedule_projects where workspace_id=p_workspace_id loop
      insert into public.wc_v2_orders(workspace_id,id,name,team_id,order_type,start_date,end_date,status)
      values (p_workspace_id,v_legacy_project.project_id,
        coalesce(v_legacy_project.project_payload->>'name',v_legacy_project.project_id),
        p_body->'projectTeams'->>v_legacy_project.project_id,'standard',
        v_legacy_project.start_date,v_legacy_project.end_date,'published');
      for v_legacy_shift in select * from public.schedule_shifts where workspace_id=p_workspace_id
        and project_id=v_legacy_project.project_id loop
        select p.* into v_person from public.wc_v2_import_rows r
          join public.wc_v2_people p on p.workspace_id=r.workspace_id and p.person_id=r.resolved_person_id
          where r.workspace_id=p_workspace_id and r.legacy_person_id=v_legacy_shift.person_id
            and r.status in ('merged','created');
        if not found or v_person.category<>v_legacy_shift.role
          or v_person.team_id<>p_body->'projectTeams'->>v_legacy_project.project_id then
          raise exception using errcode='WC001',message='LEGACY_PERSON_TEAM_OR_ROLE_INVALID'; end if;
        insert into public.wc_v2_assignments(workspace_id,id,order_id,person_id,role,trade_id,start_date,end_date)
        values (p_workspace_id,v_legacy_shift.shift_id,v_legacy_project.project_id,
          v_person.person_id,v_legacy_shift.role,v_person.trade_id,v_legacy_shift.start_date,v_legacy_shift.end_date);
        insert into public.wc_v2_active_reservations(workspace_id,assignment_id,person_id,start_date,end_date)
        values (p_workspace_id,v_legacy_shift.shift_id,v_person.person_id,
          v_legacy_shift.start_date,v_legacy_shift.end_date);
      end loop;
    end loop;
    insert into public.wc_v2_gate(workspace_id,active,activated_at)
      values (p_workspace_id,true,clock_timestamp())
      on conflict (workspace_id) do update set active=true,activated_at=excluded.activated_at;
    insert into public.wc_v2_audit(workspace_id,actor_user_id,operation)
      values (p_workspace_id,p_actor_user_id,'activate');
    return jsonb_build_object('status','OK');
  end if;
  return jsonb_build_object('status','UNKNOWN_COMMAND');
exception
  when sqlstate 'WC001' then return jsonb_build_object('status',SQLERRM);
  when exclusion_violation then return jsonb_build_object('status','SCHEDULING_CONFLICT');
  when unique_violation then return jsonb_build_object('status','DUPLICATE_ID');
  when foreign_key_violation then return jsonb_build_object('status','INVALID_REFERENCE');
  when invalid_text_representation or datetime_field_overflow then
    return jsonb_build_object('status','INVALID_REQUEST');
end $$;
revoke all on function public.work_calendar_v2_command(text,uuid,text,jsonb) from public;
grant execute on function public.work_calendar_v2_command(text,uuid,text,jsonb) to service_role;

create or replace function public.work_calendar_v2_read(
  p_workspace_id text, p_actor_user_id uuid, p_query text, p_scope jsonb default '{}'::jsonb
) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_actor public.wc_v2_members%rowtype;
  v_orders jsonb;
  v_people jsonb;
  v_teams jsonb;
  v_trades jsonb;
  v_quarantine jsonb;
  v_changes jsonb;
  v_rules jsonb;
  v_members jsonb;
  v_rows jsonb;
  v_month date;
  v_total integer;
  v_summary jsonb;
begin
  select * into v_actor from public.wc_v2_members where workspace_id=p_workspace_id
    and user_id=p_actor_user_id and is_active;
  if not found then return jsonb_build_object('status','FORBIDDEN'); end if;
  if not public.work_calendar_v2_is_active(p_workspace_id) then
    return jsonb_build_object('status','NOT_ACTIVE'); end if;
  if p_query='report' then
    if v_actor.role <> 'project_manager' then return jsonb_build_object('status','FORBIDDEN'); end if;
    if coalesce(p_scope->>'month','') !~ '^\d{4}-\d{2}$' then
      return jsonb_build_object('status','INVALID_MONTH'); end if;
    v_month := ((p_scope->>'month') || '-01')::date;
    select coalesce(jsonb_agg(jsonb_build_object(
      'personId',person_id,'alias',alias,'projectId',order_id,'trade',trade,'days',days)
      order by order_id,person_id,trade),'[]'::jsonb),coalesce(sum(days),0)
      into v_rows,v_total
    from (
      select r.person_id,p.alias,r.assignment_id,a.order_id,
        coalesce(t.name,'管理') as trade,count(*)::integer as days
      from public.wc_v2_active_reservations r
      join public.wc_v2_assignments a on a.workspace_id=r.workspace_id and a.id=r.assignment_id
      join public.wc_v2_orders o on o.workspace_id=a.workspace_id and o.id=a.order_id
      join public.wc_v2_people p on p.workspace_id=r.workspace_id and p.person_id=r.person_id
      left join public.wc_v2_trades t on t.workspace_id=a.workspace_id and t.id=a.trade_id
      cross join lateral generate_series(greatest(r.start_date,v_month),
        least(r.end_date,(v_month+interval '1 month - 1 day')::date),interval '1 day') d(day)
      where r.workspace_id=p_workspace_id and o.status in ('published','locked')
        and r.start_date < v_month+interval '1 month' and r.end_date>=v_month
      group by r.person_id,p.alias,a.order_id,t.name,r.assignment_id
    ) monthly;
    select coalesce(jsonb_agg(jsonb_build_object('trade',trade,'days',days)
      order by trade),'[]'::jsonb) into v_summary from (
      select value->>'trade' as trade,sum((value->>'days')::integer)::integer as days
      from jsonb_array_elements(v_rows) group by value->>'trade'
    ) by_trade;
    return jsonb_build_object('status','OK','month',p_scope->>'month','rows',v_rows,
      'summaryByTrade',v_summary,'totals',jsonb_build_object('days',v_total));
  elsif p_query='quarantine' then
    if v_actor.role<>'system_admin' then return jsonb_build_object('status','FORBIDDEN'); end if;
    return jsonb_build_object('status','OK','rows',coalesce((select jsonb_agg(to_jsonb(r)
      order by r.created_at,r.row_no) from public.wc_v2_import_rows r
      where r.workspace_id=p_workspace_id and r.status='pending'),'[]'::jsonb));
  elsif p_query='audit' then
    if v_actor.role not in ('project_manager','system_admin') then
      return jsonb_build_object('status','FORBIDDEN'); end if;
    return jsonb_build_object('status','OK','rows',coalesce((select jsonb_agg(to_jsonb(a)
      order by a.id desc) from (select * from public.wc_v2_audit
        where workspace_id=p_workspace_id order by id desc limit 200) a),'[]'::jsonb));
  elsif p_query <> 'bootstrap' then
    return jsonb_build_object('status','UNKNOWN_QUERY');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'name',o.name,'type',o.order_type,
    'teamId',o.team_id,'startDate',o.start_date,'endDate',o.end_date,'status',o.status,
    'revision',o.revision,'assignments',coalesce((
      select jsonb_agg(jsonb_build_object('id',a.id,'personId',a.person_id,
        'role',a.role,'tradeId',a.trade_id,'trade',t.name,'startDate',a.start_date,
        'endDate',a.end_date,'status',a.status) order by a.start_date,a.id)
      from public.wc_v2_assignments a left join public.wc_v2_trades t
        on t.workspace_id=a.workspace_id and t.id=a.trade_id
      where a.workspace_id=o.workspace_id and a.order_id=o.id and a.status='active'
        and (v_actor.role<>'worker' or a.person_id=v_actor.person_id)
    ),'[]'::jsonb)) order by o.start_date,o.id),'[]'::jsonb) into v_orders
  from public.wc_v2_orders o where o.workspace_id=p_workspace_id and (
    v_actor.role='project_manager' or
    (v_actor.role='supervisor' and o.team_id=v_actor.team_id) or
    (v_actor.role='worker' and o.status in ('published','locked') and exists (
      select 1 from public.wc_v2_assignments a where a.workspace_id=o.workspace_id
        and a.order_id=o.id and a.person_id=v_actor.person_id and a.status='active'))
  );
  select coalesce(jsonb_agg(jsonb_build_object('personId',p.person_id,'alias',p.alias,
    'employeeNo',case when v_actor.role='worker' then null else p.employee_no end,
    'tradeId',p.trade_id,'trade',t.name,'teamId',p.team_id,'category',p.category)
    order by p.alias,p.person_id),'[]'::jsonb) into v_people
  from public.wc_v2_people p left join public.wc_v2_trades t
    on t.workspace_id=p.workspace_id and t.id=p.trade_id
  where p.workspace_id=p_workspace_id and p.is_active and (
    v_actor.role in ('project_manager','system_admin') or
    (v_actor.role='supervisor' and p.team_id=v_actor.team_id) or
    (v_actor.role='worker' and p.person_id=v_actor.person_id)
  );
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by id),'[]'::jsonb)
    into v_teams from public.wc_v2_teams where workspace_id=p_workspace_id
      and (v_actor.role in ('project_manager','system_admin') or id=v_actor.team_id);
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name) order by id),'[]'::jsonb)
    into v_trades from public.wc_v2_trades where workspace_id=p_workspace_id;
  select coalesce(jsonb_agg(jsonb_build_object('teamId',team_id,'tradeId',trade_id,
    'minimumCount',minimum_count) order by team_id,trade_id),'[]'::jsonb)
    into v_rules from public.wc_v2_staffing_rules where workspace_id=p_workspace_id
      and v_actor.role='project_manager';
  if v_actor.role='system_admin' then
    select coalesce(jsonb_agg(jsonb_build_object('batchId',batch_id,'rowNo',row_no,
      'alias',alias,'employeeNo',employee_no,'category',category,'teamId',team_id,
      'tradeId',trade_id,'reason',reason,'status',status) order by created_at,row_no),'[]'::jsonb)
      into v_quarantine from public.wc_v2_import_rows
      where workspace_id=p_workspace_id and status='pending';
  else v_quarantine := '[]'::jsonb; end if;
  if v_actor.role='system_admin' then
    select coalesce(jsonb_agg(jsonb_build_object('userId',user_id,'role',role,
      'teamId',team_id,'personId',person_id,'isActive',is_active)
      order by user_id),'[]'::jsonb) into v_members
      from public.wc_v2_members where workspace_id=p_workspace_id;
  else v_members := '[]'::jsonb; end if;
  if v_actor.role in ('supervisor','project_manager') then
    select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'orderId',c.order_id,
      'assignmentId',c.assignment_id,'kind',c.kind,'reason',c.reason,'status',c.status)
      order by c.created_at),'[]'::jsonb) into v_changes
    from public.wc_v2_changes c join public.wc_v2_orders o
      on o.workspace_id=c.workspace_id and o.id=c.order_id
    where c.workspace_id=p_workspace_id and c.status='pending' and
      (v_actor.role='project_manager' or o.team_id=v_actor.team_id);
  else v_changes := '[]'::jsonb; end if;
  return jsonb_build_object('status','OK','orders',v_orders,'people',v_people,
    'teams',v_teams,'trades',v_trades,'staffingRules',v_rules,'members',v_members,
    'quarantine',v_quarantine,
    'changeRequests',v_changes,'capabilities',jsonb_build_object(
      'role',v_actor.role,'userId',v_actor.user_id,'teamId',v_actor.team_id,'personId',v_actor.person_id,
      'canSchedule',v_actor.role in ('supervisor','project_manager'),
      'canManageRoster',v_actor.role='system_admin',
      'canViewMetrics',v_actor.role='project_manager',
      'canViewReports',v_actor.role='project_manager',
      'canPublish',v_actor.role in ('supervisor','project_manager'),
      'canApproveChange',v_actor.role='project_manager',
      'canLock',v_actor.role='project_manager'
    ));
end $$;
revoke all on function public.work_calendar_v2_read(text,uuid,text,jsonb) from public;
grant execute on function public.work_calendar_v2_read(text,uuid,text,jsonb) to service_role;
