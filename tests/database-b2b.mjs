import assert from 'node:assert/strict'
import pg from 'pg'

const connectionString = process.env.WORK_CALENDAR_TEST_DATABASE_URL
if (!connectionString) throw new Error('必须指定本地隔离数据库。')
const url = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
  !['54322', '54323'].includes(url.port) || url.pathname !== '/postgres' || url.username !== 'postgres' || url.search || url.hash) {
  throw new Error('企业版测试只允许连接本机 54322 或 54323 端口的 postgres。')
}

const client = new pg.Client({ connectionString })
const workspace = `b2b-test-${process.pid}`
const admin = '10000000-0000-4000-8000-000000000001'
const manager = '10000000-0000-4000-8000-000000000002'
const supervisor = '10000000-0000-4000-8000-000000000003'
const worker = '10000000-0000-4000-8000-000000000004'
let passed = 0
const check = (condition, message) => { assert.ok(condition, message); passed += 1 }
const command = async (actor, action, body) => {
  const { rows } = await client.query('select public.work_calendar_v2_command($1,$2,$3,$4::jsonb) as result',
    [workspace, actor, action, JSON.stringify(body)])
  return rows[0].result
}
const read = async (actor, query, scope = {}) => {
  const { rows } = await client.query('select public.work_calendar_v2_read($1,$2,$3,$4::jsonb) as result',
    [workspace, actor, query, JSON.stringify(scope)])
  return rows[0].result
}
const assignment = (id, personId, role, startDate, endDate, tradeId = null) =>
  ({ id, personId, role, tradeId, startDate, endDate })
const order = (id, type, startDate, endDate, assignments) =>
  ({ id, name: id, teamId: 'team-a', type, startDate, endDate, assignments })

try {
  await client.connect()
  await client.query('begin')
  await client.query('insert into public.wc_v2_teams(workspace_id,id,name) values ($1,$2,$3),($1,$4,$5)',
    [workspace, 'team-a', '甲班组', 'team-b', '乙班组'])
  await client.query('insert into public.wc_v2_trades(workspace_id,id,name) values ($1,$2,$3)', [workspace, 'weld', '焊工'])
  for (const [id, number, alias, category, tradeId, teamId] of [
    ['staff-m1', 'M1', '青山', 'manager', null, 'team-a'],
    ['staff-m2', 'M2', '云川', 'manager', null, 'team-a'],
    ['staff-w1', 'W1', '林海', 'worker', 'weld', 'team-a'],
    ['staff-w2', 'W2', '星辰', 'worker', 'weld', 'team-a'],
  ]) {
    await client.query('insert into public.wc_v2_people(workspace_id,person_id,employee_no,alias,category,trade_id,team_id) values ($1,$2,$3,$4,$5,$6,$7)',
      [workspace, id, number, alias, category, tradeId, teamId])
  }
  for (const [id, role, teamId, personId] of [
    [admin, 'system_admin', null, null], [manager, 'project_manager', null, null],
    [supervisor, 'supervisor', 'team-a', null], [worker, 'worker', null, 'staff-w1'],
  ]) {
    await client.query('insert into public.wc_v2_members(workspace_id,user_id,role,team_id,person_id) values ($1,$2,$3,$4,$5)',
      [workspace, id, role, teamId, personId])
  }
  check((await command(admin, 'activate', {})).status === 'OK', '管理员激活失败')
  const csi = order('order-csi', 'csi_inspection', '2026-12-01', '2026-12-05', [
    assignment('a-m1', 'staff-m1', 'manager', '2026-12-01', '2026-12-03'),
    assignment('a-m2', 'staff-m2', 'manager', '2026-12-04', '2026-12-05'),
    assignment('a-w1', 'staff-w1', 'worker', '2026-12-01', '2026-12-05', 'weld'),
  ])
  check((await command(supervisor, 'save_draft', { order: csi })).status === 'OK', 'CSI 草稿创建失败')
  check((await command(supervisor, 'publish', { orderId: csi.id, expectedRevision: 1 })).status === 'OK', 'CSI 接力覆盖未允许发布')
  const gap = order('order-gap', 'csi_inspection', '2026-12-10', '2026-12-12', [
    assignment('a-gap', 'staff-m1', 'manager', '2026-12-10', '2026-12-10'),
  ])
  check((await command(supervisor, 'save_draft', { order: gap })).status === 'OK', '断档草稿失败')
  check((await command(supervisor, 'publish', { orderId: gap.id, expectedRevision: 1 })).status === 'CSI_MANAGER_GAP', 'CSI 断档未阻断')
  const overlap = order('order-overlap', 'standard', '2026-12-05', '2026-12-06', [
    assignment('a-overlap', 'staff-w1', 'worker', '2026-12-05', '2026-12-06', 'weld'),
  ])
  check((await command(supervisor, 'save_draft', { order: overlap })).status === 'OK', '重叠草稿未允许保存')
  check((await command(supervisor, 'publish', { orderId: overlap.id, expectedRevision: 1 })).status === 'SCHEDULING_CONFLICT', '同日端点冲突未阻断')
  const afterConflict = await client.query('select count(*)::int as count from public.wc_v2_active_reservations where workspace_id=$1 and assignment_id=$2', [workspace, 'a-overlap'])
  check(afterConflict.rows[0].count === 0, '冲突发布留下占用')
  const monthly = order('order-month', 'standard', '2026-12-29', '2027-01-03', [
    assignment('a-month', 'staff-w2', 'worker', '2026-12-29', '2027-01-03', 'weld'),
  ])
  check((await command(supervisor, 'save_draft', { order: monthly })).status === 'OK', '跨月草稿失败')
  check((await command(supervisor, 'publish', { orderId: monthly.id, expectedRevision: 1 })).status === 'OK', '跨月发布失败')
  const december = await read(manager, 'report', { month: '2026-12' })
  const january = await read(manager, 'report', { month: '2027-01' })
  check(december.rows.find((row) => row.projectId === monthly.id)?.days === 3, '12 月人天错误')
  check(january.rows.find((row) => row.projectId === monthly.id)?.days === 3, '1 月人天错误')
  check(december.summaryByTrade.some((row) => row.trade === '焊工' && row.days >= 3), '工种汇总错误')
  const change = await command(supervisor, 'request_change', {
    orderId: monthly.id, assignmentId: 'a-month', kind: 'exit_days', startDate: '2026-12-31',
    endDate: '2026-12-31', reason: '现场调整', expectedRevision: 2,
  })
  check(change.status === 'OK', '退出日期申请失败')
  check((await command(manager, 'approve_change', { changeId: change.changeId })).status === 'OK', '退出日期审批失败')
  const adjusted = await read(manager, 'report', { month: '2026-12' })
  check(adjusted.rows.filter((row) => row.projectId === monthly.id).reduce((sum, row) => sum + row.days, 0) === 2, '退出后 12 月人天错误')
  check((await command(manager, 'lock', { orderId: monthly.id, expectedRevision: 3, confirm: true })).status === 'OK', '锁定失败')
  check((await command(supervisor, 'request_change', { orderId: monthly.id, assignmentId: 'a-month', kind: 'exit_days', startDate: '2027-01-01', endDate: '2027-01-01', reason: '不应成功', expectedRevision: 4 })).status !== 'OK', '锁定后仍可变更')
  const own = await read(worker, 'bootstrap')
  check(own.orders.every((item) => item.assignments.every((row) => row.personId === 'staff-w1')), '工人读到其他人的分段')
  const workerChange = await command(worker, 'request_change', {
    orderId: csi.id, assignmentId: 'a-w1', kind: 'exit_days', startDate: '2026-12-02',
    endDate: '2026-12-02', reason: '个人申请退出', expectedRevision: 2,
  })
  check(workerChange.status === 'OK', '工人不能申请自己的退出日期')
  check((await command(worker, 'request_change', {
    orderId: csi.id, assignmentId: 'a-m1', kind: 'exit_days', startDate: '2026-12-02',
    endDate: '2026-12-02', reason: '越权申请', expectedRevision: 2,
  })).status === 'FORBIDDEN', '工人能申请他人的退出日期')
  check((await command(manager, 'approve_change', { changeId: workerChange.changeId })).status === 'OK', '工人退出申请审批失败')
  check((await command(admin, 'deactivate_member', { userId: worker })).status === 'OK', '管理员停用成员失败')
  check((await read(worker, 'bootstrap')).status === 'FORBIDDEN', '已停用成员仍可读取')
  check((await command(admin, 'deactivate_member', { userId: admin.toUpperCase() })).status === 'FORBIDDEN', '管理员可以停用自己')
  const imported = await command(admin, 'import_roster', { rows: [
    { employeeNo: null, alias: '长河', category: 'worker', teamId: 'team-a', tradeId: 'weld' },
    { employeeNo: 'W1', alias: '秋水', category: 'worker', teamId: 'team-a', tradeId: 'weld' },
  ] })
  check(imported.status === 'OK', '人员导入失败')
  const pending = await client.query('select count(*)::int as count from public.wc_v2_import_rows where workspace_id=$1 and batch_id=$2 and status=$3',
    [workspace, imported.batchId, 'pending'])
  check(pending.rows[0].count === 2, '无编号或同号异名未进入待确认')
  check((await read(admin, 'quarantine')).rows.length === 2, '待确认清单读取失败')
  check((await command(manager, 'set_staffing_rule', { teamId: 'team-a', tradeId: 'weld', minimumCount: 2 })).status === 'OK', '预警阈值保存失败')
  const warned = order('order-warning', 'standard', '2027-01-10', '2027-01-10', [
    assignment('a-warning', 'staff-w2', 'worker', '2027-01-10', '2027-01-10', 'weld'),
  ])
  check((await command(supervisor, 'save_draft', { order: warned })).status === 'OK', '预警草稿失败')
  const warning = await command(supervisor, 'publish', { orderId: warned.id, expectedRevision: 1 })
  check(warning.status === 'STAFFING_WARNING' && warning.warnings.length === 1, '人数预警未要求原因')
  check((await command(supervisor, 'publish', { orderId: warned.id, expectedRevision: 1, overrideReason: '现场已确认安全措施' })).status === 'OK', '填写原因后发布失败')
  const audit = await read(manager, 'audit')
  check(audit.rows.some((row) => row.operation === 'publish' && row.order_id === warned.id && row.reason === '现场已确认安全措施'), '预警放行没有审计记录')

  const legacyWorkspace = `${workspace}-legacy`
  const legacyCommand = async (action, body) => (await client.query(
    'select public.work_calendar_v2_command($1,$2,$3,$4::jsonb) as result',
    [legacyWorkspace, admin, action, JSON.stringify(body)],
  )).rows[0].result
  await client.query('insert into public.wc_v2_teams(workspace_id,id,name) values ($1,$2,$3)', [legacyWorkspace, 'team-a', '甲班组'])
  await client.query('insert into public.wc_v2_trades(workspace_id,id,name) values ($1,$2,$3)', [legacyWorkspace, 'weld', '焊工'])
  await client.query('insert into public.wc_v2_members(workspace_id,user_id,role) values ($1,$2,$3)', [legacyWorkspace, admin, 'system_admin'])
  await client.query('insert into public.app_state(id,payload) values ($1,$2::jsonb)',
    [`${legacyWorkspace}:staff`, JSON.stringify({ managers: [], workers: [{ id: 'legacy-worker', name: '青山' }] })])
  await client.query('insert into public.schedule_projects(workspace_id,project_id,project_payload,start_date,end_date) values ($1,$2,$3::jsonb,$4,$5)',
    [legacyWorkspace, 'legacy-order', JSON.stringify({ name: '旧工单' }), '2027-02-01', '2027-02-02'])
  await client.query('insert into public.schedule_shifts(workspace_id,shift_id,project_id,person_id,role,trade_tag,start_date,end_date) values ($1,$2,$3,$4,$5,$6,$7,$8)',
    [legacyWorkspace, 'legacy-shift', 'legacy-order', 'legacy-worker', 'worker', '焊工', '2027-02-01', '2027-02-02'])
  check((await legacyCommand('activate', { projectTeams: { 'legacy-order': 'team-a' } })).status === 'LEGACY_PERSON_UNRESOLVED', '旧人员未确认却允许切换')
  const prepared = await legacyCommand('prepare_legacy', {})
  check(prepared.status === 'OK' && prepared.rowCount === 1, '旧人员未进入待确认清单')
  check((await legacyCommand('resolve_import', { batchId: prepared.batchId, rowNo: 1, decision: 'create', employeeNo: 'L1', teamId: 'team-a', tradeId: 'weld' })).status === 'OK', '旧人员确认失败')
  check((await legacyCommand('activate', { projectTeams: { 'legacy-order': 'team-a' } })).status === 'OK', '旧数据切换失败')
  const copied = await client.query('select count(*)::int as count from public.wc_v2_active_reservations where workspace_id=$1', [legacyWorkspace])
  check(copied.rows[0].count === 1, '旧排班没有占用记录')
  const guarded = await client.query('savepoint legacy_guard')
  void guarded
  try {
    await client.query('update public.schedule_projects set project_payload=$1::jsonb where workspace_id=$2', [JSON.stringify({ name: '不应保存' }), legacyWorkspace])
    check(false, '切换后旧表仍能写入')
  } catch (error) {
    check(error.code === 'WC410', '旧写入没有被企业版门禁拒绝')
    await client.query('rollback to savepoint legacy_guard')
  }
  console.log(`enterprise database checks: ${passed} passed, 0 failed`)
} finally {
  try { await client.query('rollback') } finally { await client.end() }
}
