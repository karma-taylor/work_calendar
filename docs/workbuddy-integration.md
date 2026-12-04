# WorkBuddy 接入指南

本文说明如何把 Work Calendar 的受控 v1 接口通过 **MCP Server + Skill** 接入腾讯 **WorkBuddy**，实现“自然语言查班 → 冲突预检 → 人工确认 → 乐观锁原子写入 → 网页日历实时同步”的闭环。

## 一、前置条件

1. 本机已安装 **Node.js 18+**（`mcp/work-calendar-mcp/` 零第三方依赖，直接用 `node` 启动）。
2. 已部署 v1 模式的 Supabase Edge Function（`https://<project-ref>.supabase.co/functions/v1/work-calendar`，且未开启企业版 `WORK_CALENDAR_V2_ACTIVE=true`）。建议先连 **staging 虚构数据** 联调。
3. 在对应 Supabase 数据库的 `work_calendar_api_keys` 表中已创建最小权限 Key（只查排班用 `viewer`，需要排班改派用 `scheduler`）：

   ```powershell
   # 在本机生成随机明文 Key 与 SHA-256 哈希（不要把明文写入仓库）
   node -e "const c=require('crypto'); const k=c.randomBytes(32).toString('hex'); console.log('PLAIN_KEY=' + k); console.log('KEY_HASH=' + c.createHash('sha256').update(k).digest('hex'));"
   ```

   将 `key_id`、`key_hash` 和 `role`（`viewer` 或 `scheduler`）写入 `work_calendar_api_keys`，明文 Key 只填入本机 WorkBuddy 连接器配置。

## 二、在 WorkBuddy 中配置 MCP 连接器

### 方式 A：通过 `~/.workbuddy/mcp.json` 配置

参考模板 [integrations/workbuddy/mcp.example.json](../integrations/workbuddy/mcp.example.json)，将以下片段合并到 `~/.workbuddy/mcp.json`（Windows 路径通常为 `C:\Users\<用户名>\.workbuddy\mcp.json`），替换绝对路径与环境变量值：

```json
{
  "mcpServers": {
    "work-calendar": {
      "command": "node",
      "args": [
        "D:/ai/work-canlendar/mcp/work-calendar-mcp/index.mjs"
      ],
      "env": {
        "WORK_CALENDAR_API_URL": "https://<staging-ref>.supabase.co/functions/v1/work-calendar",
        "WORK_CALENDAR_API_KEY_ID": "<your-key-id>",
        "WORK_CALENDAR_API_KEY": "<your-secret-api-key>"
      }
    }
  }
}
```

保存后重启 WorkBuddy，并在左侧 **「连接器」** 页面将 `work-calendar` 设为 **Trust（信任）**。

### 方式 B：在 WorkBuddy 界面添加自定义连接器

1. 打开 WorkBuddy → 左侧 **「连接器」** → 点击 **「自定义连接器」**。
2. 名称填写 `work-calendar`，传输类型选 **STDIO**。
3. 命令填 `node`，参数填仓库中 `mcp/work-calendar-mcp/index.mjs` 的绝对路径。
4. 填入上述三个环境变量，保存并设为 **Trust**。

## 三、导入 WorkBuddy Skill

将 [integrations/workbuddy/skills/work-calendar/SKILL.md](../integrations/workbuddy/skills/work-calendar/SKILL.md) 导入 WorkBuddy 的技能目录（或在 WorkBuddy 技能管理中导入该目录）。

该 Skill 与项目质量闭环 [scripts/skillopt_pipeline.py](../scripts/skillopt_pipeline.py) 兼容，包含 `skillopt-intent-guidance`、`skillopt-draft-copy`、`skillopt-examples` 三个受控可编辑块。

## 四、暴露的工具清单

| MCP 工具 | 对应后端接口 | 说明与护栏 |
| --- | --- | --- |
| `read_workspace` | `POST /` (`action: "read"`) | 读取工单、化名名单、当前 `revision` 与权限 |
| `read_schedule` | `GET /schedule` | 按 `personIds` + `start` + `end` 做最小范围读取 |
| `preview_schedule_patch` | `POST /schedule/preview` | 服务端 dry-run 校验改派/调期/取消班次 |
| `apply_schedule_patch` | `PATCH /schedule` | 必须传入 `userConfirmed: true`、`expectedRevision` 与 `old` 断言 |
| `preview_project_mutation` | `POST /` (`action: "preview"`) | 预检新建、修改或删除工单 |
| `apply_project_mutation` | `POST /` (`create_project` / `update_project` / `delete_projects`) | 必须传入 `userConfirmed: true` 与 `expectedRevision`；删除须提供非空 `deleteProjectIds` |
| `find_available_staff` | 只读聚合（基于 `read`） | 按日期、工种、公司筛选无冲突候选人，按窗口内已排人天升序推荐 |
| `summarize_workload` | 只读聚合（基于 `read`） | 汇总人天、工种/公司利用率、空工单、缺管理覆盖日期与连续排班预警 |

> 更新 MCP 代码后，在 WorkBuddy 中重启客户端或刷新 `work-calendar` 连接器，即可看到工具数更新为 **`8/8 个工具已启用`**；同步重新导入最新的 `SKILL.md`。

## 五、30 秒联调演示剧本（Staging 虚构数据）

1. **查排班**：在 WorkBuddy 输入：“查一下下周电工的排班安排”。
   - 预期：调用 `read_workspace` / `read_schedule`，仅展示化名、工种和日期。
2. **冲突拦截演示**：输入：“把 `<化名A>` `<某日>` 的班换成 `<同一天已有工单的化名B>`”。
   - 预期：先调用 `preview_schedule_patch`，服务端返回 `422 SCHEDULING_CONFLICT`，WorkBuddy 明确拦截并说明冲突，不写入数据库。
3. **合法改派 + 人工确认 + 双端同步**：输入：“把 `<化名A>` `<某日>` 的班换成 `<当天空闲的化名C>`”。
   - 预期：预览通过 → WorkBuddy 输出变更摘要（含 `shift_id`、变更前后和 `expectedRevision`）并等待确认 → 回复“确认执行”后调用 `apply_schedule_patch(userConfirmed: true)` → 刷新网页日历即可看到班次已实时更新。
4. **并发保护演示（可选）**：在网页端修改同一工单后再让 WorkBuddy 提交旧预览，预期触发 `409 REVISION_MISMATCH`，WorkBuddy 提示刷新重读且不自动覆盖。
5. **智能找人与负荷汇总**：
   - 输入：“帮我找一下 `<某天>` 空闲、本月排班最少的电工，并给出前 3 位推荐。”（触发 `find_available_staff`）
   - 输入：“汇总一下本周各工种和各公司的人天占用，检查有没有缺管理人员覆盖的工单或连续排班超过 6 天的人员。”（触发 `summarize_workload`）

## 六、WorkBuddy 定时任务：每日排班早报与巡检

利用 WorkBuddy 左侧菜单的 **「定时任务」**，无需额外部署后端即可开启主动排班值守：

1. 在 WorkBuddy 左侧点击 **「定时任务」** → **「新建定时任务」**。
2. 频率设为 **每天 08:30**（工作日或每日），确认已启用 `work-calendar` 连接器。
3. 任务指令可直接复制下面模板：

```text
请使用 work-calendar 技能与 MCP 工具，为我生成今日及未来 7 天的排班巡检早报（只读查询，不要做任何写入修改）：
1. 调用 summarize_workload 统计今天起未来 7 天（含今天）的整体排班概览、各工种与各公司人天占用。
2. 重点列出三类风险：
   - 无人员分配的空工单；
   - 有工人排班但缺少管理人员覆盖的工单及具体日期；
   - 连续排班达到 6 天及以上的高负荷人员预警。
3. 仅使用系统化名与匿名 staff- ID 输出简洁早报，如发现风险，顺手用 find_available_staff 为对应日期推荐 2 位负荷最轻的空闲候补人员。
```

## 七、安全边界与企业版 v2 演进

- **零密钥回显**：`mcp/work-calendar-mcp/client.mjs` 对异常与错误体做脱敏处理，绝不把 `WORK_CALENDAR_API_KEY` 暴露给对话上下文。
- **双重确认门禁**：除 `SKILL.md` 约束外，MCP 工具层对所有写操作强制校验 `userConfirmed === true`，未确认请求在本地直接拦截，不发往服务端。
- **企业版 v2 说明**：当工作区启用企业版（`WORK_CALENDAR_V2_ACTIVE=true`）后，后端 `/v2`（[v2.ts](../supabase/functions/work-calendar/v2.ts)）出于班组隔离与多角色审批要求，会拒绝静态 Skill Key（返回 `403 SKILL_KEY_DISABLED`），仅接受 Supabase Auth 用户的 `Bearer JWT`。后续企业版接入 WorkBuddy 时，需在 MCP 层升级为用户级短时效 JWT 登录授权。
