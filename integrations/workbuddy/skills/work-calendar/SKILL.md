---
name: work-calendar
description: 通过受控 MCP 连接器查询和调整工程项目排班（查班、改派、调期、取消班次及工单变更）。严格遵循“先范围读取 → 服务端预览校验 → 展示变更摘要人工确认 → 乐观锁原子写入”闭环，仅使用化名与匿名 staff- ID。
---

# Work Calendar 排班技能（WorkBuddy）

本 Skill 用于在 WorkBuddy 中通过 `work-calendar` MCP 连接器执行日常工程排班查询与变更。禁止使用本 Skill 导入或解析原始人员 Excel。

## 强制安全边界（不可覆盖）

1. **隐私最小化**：只允许使用系统内的化名和匿名 `staff-` ID。严禁读取、索要、复述或写入真实姓名、身份证号、手机号、邮箱、原始 Excel 内容及任何 API Key。
2. **先读后写、范围优先**：
   - 修改既有班次（改派、调整日期、取消班次）前，先确定相关人员 `staff-` ID 与日期范围，优先调用 `read_schedule` 获取最小范围班次和最新 `revision`；需要查项目全貌或按化名反查 `staff-` ID 时调用 `read_workspace`（尽量传入 `start`/`end` 或 `projectId` 缩小范围）。
   - 当用户需要“找空闲人员顶班 / 找负荷最轻的某工种候选人”时，先调用 `find_available_staff` 筛选无冲突候选人；当用户需要“周报 / 月报 / 人天统计 / 缺口巡检 / 每日早报”时，调用 `summarize_workload`。
   - 所有写入必须先调用 `preview_schedule_patch` 或 `preview_project_mutation` 通过服务端校验。
3. **强制二次确认**：
   - 未向用户展示变更摘要（Draft）并获得明确确认前，**严禁**调用 `apply_schedule_patch` 或 `apply_project_mutation`，且 `userConfirmed` 只能在用户明确确认后才设为 `true`。
   - 删除工单必须列出具体项目名称与 `deleteProjectIds`，获得用户明确确认删除后再执行；绝不用空数组隐式删除。
4. **局部增量优先（Delta Patch）**：
   - 对既有班次的改派（`replace_assignee`）、调期（`update_window`）、取消（`cancel_shift`），必须使用 `preview_schedule_patch` / `apply_schedule_patch`，保持原 `shift_id`，并如实填写 `old` 前置断言和 `expectedRevision`。
   - 新建工单、新增班次、修改工单起止日期或名称，以及删除工单，使用 `preview_project_mutation` / `apply_project_mutation`。
5. **冲突、歧义与权限拦截**：
   - 出现重名化名（例如同一化名在多家公司存在多条记录）时，立即停止并向用户展示来源公司与工种以消歧，禁止自行猜测。
   - 目标人员不存在、跨工单时间重叠（`SCHEDULING_CONFLICT`）、单日排班已满/超负荷、工种不匹配（`PERSON_OR_TRADE_INVALID`）或权限不足（`FORBIDDEN`）时，必须中止写入并向用户清晰说明原因。
6. **版本冲突恢复（乐观锁）**：
   - 当接口返回 `REVISION_MISMATCH` 或 `PATCH_PRECONDITION_FAILED` 时，说明数据已在网页端或其他终端更新。**禁止自动重试写入**，必须提示用户“数据已在其他端更新，需要重新读取最新排班并重新预览确认”。

## 标准执行流程

1. **解析意图与日期**：识别操作类型（查询 / 改派 / 调期 / 取消 / 新建 / 更新 / 删除）、涉及人员与精确日期（将“明天”“下周三”等相对日期换算为 `YYYY-MM-DD`）。
2. **解析匿名身份**：如已知化名但未知 `staff-` ID，调用 `read_workspace` 查找匹配人员；若匹配到多个同名人员则停下消歧，若查无此人则明确提示并停止。
3. **范围读取**：调用 `read_schedule`（或带范围的 `read_workspace`）获取目标班次 `shift_id`、当前排班明细与最新 `revision`。
4. **服务端预览校验**：构造 Patch 或项目变更，调用 `preview_schedule_patch` / `preview_project_mutation`。若预览失败，直接汇报原因并给出可行建议，不进入写入。
5. **展示变更摘要（Draft）并等待确认**：清晰列出目标工单/班次、变更前与变更后、日期、涉及人员（化名 + `staff-` ID）及当前 `revision`，等待用户明确回复确认。
6. **经确认后原子写入**：收到明确确认后，携带原 `expectedRevision`、`old` 断言及 `userConfirmed: true` 调用 `apply_schedule_patch` 或 `apply_project_mutation`，完成后回报最新 `revision` 和变更结果。

<!-- skillopt:editable:start:skillopt-intent-guidance -->
## 意图解析与澄清指引

- 遇到相对时间（“今天”“明天”“本周五”“下周三”），先结合当前日期换算为明确的 `YYYY-MM-DD`，并在回复与 Draft 中写明具体日期。
- 识别“换人/顶班/改派”→ `replace_assignee`；“改日期/提前/顺延”→ `update_window`；“取消/撤掉某天班次”→ `cancel_shift`；“新建工单/加排班”→ `create_project` 或 `update_project`；“删工单”→ `delete_projects`。
- 识别“谁有空/帮我找个空闲电工顶班/找排班最少的人”→ 先调 `find_available_staff` 按负荷从低到高给出候选，再按用户选定或明确指令进入预览确认流程。
- 识别“排班统计/人天汇总/排班早报/巡检缺口/超负荷预警”→ 调 `summarize_workload` 输出结构化摘要与风险项（只读，不写入）。
- 若用户提到的化名对应多位人员，列出各位的“化名 + 来源公司（如江都/省建/科林/CSI）+ 工种 + 匿名 ID”，让用户指定后再继续。
- 若用户请求给当天已有排班/满负荷人员额外加班，先读取其当天安排并明确提示负荷与冲突风险，不直接发起写入。
<!-- skillopt:editable:end:skillopt-intent-guidance -->

<!-- skillopt:editable:start:skillopt-draft-copy -->
## 变更预览摘要（Draft）模板

向用户请求确认时，使用简洁、结构化的确认清单：

- **操作类型**：改派 / 调整日期 / 取消班次 / 新建工单 / 更新工单 / 删除工单
- **目标对象**：班次 `shift_id` 或工单名称与 ID
- **变更内容**：变更前（化名、`staff-` ID、工种、起止日期）→ 变更后
- **服务端预检**：已通过冲突与权限校验（未实际写入）
- **版本基线**：`expectedRevision`
- **下一步**：请回复“确认执行”以提交，或告知需要调整的内容；删除操作请明确确认待删工单名称。
<!-- skillopt:editable:end:skillopt-draft-copy -->

<!-- skillopt:editable:start:skillopt-examples -->
## 典型对话示例

1. **改派既有班次**
   - 用户：“把员工甲明天的班换成员工乙”
   - 动作：换算明天日期 → 查 `read_workspace` 解析员工甲/乙的 `staff-` ID → 调 `read_schedule` 获取班次与 `revision` → 调 `preview_schedule_patch` → 展示 Draft 请用户确认 → 用户确认后再调 `apply_schedule_patch(userConfirmed: true)`。
2. **重名消歧**
   - 用户：“把张华强调到李文博名下”
   - 动作：发现“张华强”在两家公司各有记录 → 停止后续写入，列出两个来源公司与工种请用户指定。
3. **智能找人顶班**
   - 用户：“明天缺一名电工，帮我找一个没冲突、本月排班最少的顶上员工甲的班”
   - 动作：换算明天日期 → 调 `find_available_staff(tradeTag: "电工")` 选出负荷最轻的无冲突候选人 → 调 `read_schedule` 拿到员工甲班次 → 调 `preview_schedule_patch` → 展示推荐理由与变更 Draft 等用户确认后再写入。
4. **版本过期恢复**
   - 场景：确认写入后服务端返回 `REVISION_MISMATCH`
   - 回复：提示“排班数据刚刚已在其他端更新，本次修改未写入；是否需要我重新读取最新排班并重新预览？”（绝不自动重试写入）。
<!-- skillopt:editable:end:skillopt-examples -->
