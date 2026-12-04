# Security deployment checklist

Run this sequence in a new Supabase staging project before touching production.

1. Back up staging, then apply all SQL migrations in order, including `202610260005_atomic_schedule_writes.sql`. The third migration creates the normalized shift projection; the new migration makes project and shift writes atomic and reconciles existing shifts from the project snapshot. It stops if an old project lacks assignment details. Create the intended web member with an explicit role:

   ```sql
   insert into public.work_calendar_members (email, role)
   values ('owner@example.com', 'roster_admin');
   ```

2. Generate a 32-byte Skill secret locally. Store only its SHA-256 hex digest in the database:

   ```bash
   openssl rand -base64 32
   printf '%s' '<generated-secret>' | shasum -a 256
   ```

   ```sql
   insert into public.work_calendar_api_keys (key_id, key_hash, role)
   values ('codex-primary', '<sha256-hex>', 'roster_admin');
   ```

3. Pre-create each permitted Supabase Auth user, disable new-user signups, and configure email rate limits. The web client requests Magic Links with `shouldCreateUser: false`. Deploy the Edge Function with `WORK_CALENDAR_ALLOWED_ORIGIN` set to the exact staging web origin and `WORK_CALENDAR_WORKSPACE_ID=default`. Set the function dashboard's legacy JWT verification toggle to **off**, because the function validates both web JWTs and Skill API keys itself. Do not set the retired `WORK_CALENDAR_API_KEY` secret.

4. Schedule `select public.purge_work_calendar_retention();` once daily with Supabase Cron. Configure staging Auth with its staging redirect URL, email rate limit, and attack protection.

5. Verify before production cutover:

   - viewer cannot create, update, delete, change staff, or read metrics;
   - scheduler can change projects but cannot change staff or read metrics;
   - roster_admin can change staff and read metrics;
   - revoked key (including non-null `revoked_at`), invalid key ID, expired key, invalid JWT, and an off-origin browser request are rejected;
   - a missing project in an update is not deleted; deletion requires explicit IDs and a current revision;
   - duplicate assignment, overlapping assignment, invalid role, oversized body, and invalid staff record are rejected;
   - a scoped `GET /schedule` followed by `POST /schedule/preview` and `PATCH /schedule` changes only the requested `shift_id`;
   - stale revision, stale `old` assertion, missing replacement person, incompatible trade, and replacement-person overlap all return errors without changing any shift; a second Patch failure also rolls back the first Patch;
   - project JSON, normalized shifts, revision, and history remain unchanged together when synchronization fails;
   - event rows contain role and actor identity but no secret or raw prompt.

6. Production cutover requires separate approval: back up anonymous state, apply migrations, deploy the function, create a new production Skill key record, update `WORK_CALENDAR_API_KEY_ID` and the secret in Codex, then revoke every retired key row. Re-run the checks above against production.

## 企业版第一期 staging 切换

这部分只适用于企业版。先取得项目所有人的确认并备份 staging 数据库，核实备份可恢复，再操作；生产需要另行审批。所有人员、工单和账号均先使用虚构数据验收。

1. 先执行 `202610260005_atomic_schedule_writes.sql` 和 `202612030006_b2b_core.sql`，再部署新的 Edge Function。此时保持 `WORK_CALENDAR_V2_ACTIVE=false`，旧接口继续运行。
2. 在 Supabase Auth 中预建用户并关闭公开注册。用 SQL 编辑器以数据库管理员身份创建首位企业版系统管理员、班组和工种；下面的 UUID 必须替换为该用户真实的 Auth UID：

   ```sql
   insert into public.wc_v2_members(workspace_id,user_id,role)
   values ('default','00000000-0000-4000-8000-000000000001','system_admin');
   insert into public.wc_v2_teams(workspace_id,id,name)
   values ('default','team-a','测试班组');
   insert into public.wc_v2_trades(workspace_id,id,name)
   values ('default','weld','焊工');
   ```

3. 若旧工作区已有排班，用 `work_calendar_v2_command('default', '<管理员 UID>', 'prepare_legacy', '{}'::jsonb)` 把旧人员放入待确认清单。逐条核实员工编号、班组与工种，并用 `resolve_import` 创建或合并；未确认的旧班次人员会阻止激活。旧项目也必须逐一映射班组，激活时传 `projectTeams`。切换会在同一事务中复制旧工单、分段和占用，并在日期冲突或身份不符时整体回滚。不要在旧人员尚未确认时激活。
4. 先将服务端密钥 `WORK_CALENDAR_V2_ACTIVE` 设为 `true` 并确认旧接口仍可用、企业接口仍返回 503；在维护窗口调用 `activate` 并检查返回 `OK`，然后部署设置 `VITE_APP_MODE=enterprise` 的网页。数据库激活后旧接口返回 410，旧表写入被触发器拦截。不要在企业版已发生写入后直接关闭门禁或恢复旧写入口，这会造成两套数据分叉。
5. 用虚构数据验收人员待确认、四类角色、跨组不可见、草稿、闭区间同日冲突、CSI 管理接力与断档、人数预警放行原因、审批退出、锁定、审计和跨月计划人天。报表不代表实际出勤或财务结算。验收通过后再考虑生产切换。
