# 项目结构

| 文件或模块 | 职责 |
| --- | --- |
| `src/App.jsx`、`src/AuthGate.jsx` | 组织日历、工单编辑和登录页面。 |
| `src/features/calendar/` | 计算月视图日期和区间，并绘制日历。 |
| `src/features/roster/` | 校验并读取安全名单，提供人员选择组件。 |
| `src/features/projects/` | 保留班次 ID，生成编辑结果和局部 Patch。 |
| `src/lib/cloudStore.js` | 调用受控接口，保存当前 revision 和权限。 |
| `src/lib/localStore.js` | 读写本地模式的浏览器缓存和名单文件句柄。 |
| `src/EnterpriseApp.jsx`、`src/lib/enterpriseDomain.js`、`src/lib/enterpriseStore.js` | 企业版工单、人员待确认、规则和报表界面及接口。 |
| `supabase/functions/work-calendar/` | 验证身份、角色、输入，并调用数据库事务。 |
| `supabase/migrations/` | 定义表、权限、排班约束和原子写入函数。 |
| `supabase/migrations/202612030006_b2b_core.sql` | 企业版关系表、已发布占用锁、旧数据切换、审计与报表。 |
| `scripts/pseudonymize-roster.mjs` | 在仓库外生成可导入的匿名人员名单。 |
| `tests/` | 验证前端规则、服务端策略和数据库事务。 |

# 调用关系

网页经 `AuthGate` 登录，由 `App` 调用人员、日历和工单模块；云端模式通过 `cloudStore` 调用 Edge Function。Edge Function 校验请求后调用数据库 RPC；局部 Patch 和整单更新都在单个数据库事务中更新班次、工单快照和 revision。本地模式只使用浏览器本地数据，不调用云端。

企业版由 `EnterpriseApp` 经 `enterpriseStore` 调用 Edge Function 的 `/v2`；服务端验证 JWT 和成员身份，数据库命令函数在同一事务内处理排班、状态、变更与审计。`wc_v2_active_reservations` 对已发布人员日期使用闭区间排他约束。数据库激活门禁后，旧接口和旧表写入同时停用。

# 关键决定

- 云端配置不完整时直接报错；只有明确的本地模式才使用浏览器缓存。
- 既有班次保持稳定 ID 和参与日期；改派走预览与 Patch，新增班次及工单信息修改走原子整单更新。两类修改同时发生时请分次保存。
- 原始名单须先在仓库外转换成安全格式；网页拒绝未标记的 Excel。
- 数据库迁移新增文件，不改写已应用的历史迁移；staging 迁移须先备份并确认。
- 企业版草稿不占用人员；发布后不得直接覆盖分段。项目负责人审批变更后，原分段作废，新分段才生效。锁定后只允许追加备注，备注不改变计划人天。
