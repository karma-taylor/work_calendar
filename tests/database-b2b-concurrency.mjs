import assert from 'node:assert/strict'
import pg from 'pg'

const connectionString = process.env.WORK_CALENDAR_TEST_DATABASE_URL
if (!connectionString) throw new Error('必须指定本地隔离数据库。')
const url = new URL(connectionString)
if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
  !['54322', '54323'].includes(url.port) || url.pathname !== '/postgres' || url.username !== 'postgres' || url.search || url.hash) {
  throw new Error('并发测试只允许连接本机 54322 或 54323 端口的 postgres。')
}

const workspace = `b2b-concurrent-${process.pid}-${Date.now()}`
const actor = '10000000-0000-4000-8000-000000000002'
const admin = '10000000-0000-4000-8000-000000000001'
const setup = new pg.Client({ connectionString })
const first = new pg.Client({ connectionString })
const second = new pg.Client({ connectionString })
let setupConnected = false
const command = async (client, action, body, userId = actor) => (await client.query(
  'select public.work_calendar_v2_command($1,$2,$3,$4::jsonb) as result',
  [workspace, userId, action, JSON.stringify(body)],
)).rows[0].result

try {
  await Promise.all([setup.connect(), first.connect(), second.connect()])
  setupConnected = true
  await setup.query('begin')
  await setup.query('insert into public.wc_v2_teams(workspace_id,id,name) values ($1,$2,$3)', [workspace, 'team-a', '甲班组'])
  await setup.query('insert into public.wc_v2_trades(workspace_id,id,name) values ($1,$2,$3)', [workspace, 'weld', '焊工'])
  await setup.query('insert into public.wc_v2_people(workspace_id,person_id,employee_no,alias,category,trade_id,team_id) values ($1,$2,$3,$4,$5,$6,$7)',
    [workspace, 'staff-w1', 'W1', '青山', 'worker', 'weld', 'team-a'])
  await setup.query('insert into public.wc_v2_members(workspace_id,user_id,role) values ($1,$2,$3)', [workspace, actor, 'project_manager'])
  await setup.query('insert into public.wc_v2_members(workspace_id,user_id,role) values ($1,$2,$3)', [workspace, admin, 'system_admin'])
  assert.equal((await command(setup, 'activate', {}, admin)).status, 'OK')
  for (const id of ['one', 'two']) {
    assert.equal((await command(setup, 'save_draft', { order: {
      id, name: id, teamId: 'team-a', type: 'standard', startDate: '2027-03-01', endDate: '2027-03-02',
      assignments: [{ id: `shift-${id}`, personId: 'staff-w1', role: 'worker', tradeId: 'weld', startDate: '2027-03-01', endDate: '2027-03-02' }],
    } })).status, 'OK')
  }
  await setup.query('commit')
  await first.query('begin')
  await second.query('begin')
  const secondPid = (await second.query('select pg_backend_pid() as pid')).rows[0].pid
  assert.equal((await command(first, 'publish', { orderId: 'one', expectedRevision: 1 })).status, 'OK')
  const competing = command(second, 'publish', { orderId: 'two', expectedRevision: 1 })
  let blocked = false
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const activity = await setup.query('select wait_event_type from pg_stat_activity where pid=$1', [secondPid])
    if (activity.rows[0]?.wait_event_type === 'Lock') { blocked = true; break }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.ok(blocked, '第二个发布没有等待第一个事务的占用锁')
  await first.query('commit')
  assert.equal((await competing).status, 'SCHEDULING_CONFLICT')
  await second.query('commit')
  const state = await setup.query('select count(*)::int as count from public.wc_v2_active_reservations where workspace_id=$1', [workspace])
  assert.equal(state.rows[0].count, 1)
  console.log('enterprise concurrency checks: 4 passed, 0 failed')
} finally {
  await Promise.allSettled([first.query('rollback'), second.query('rollback')])
  if (setupConnected) {
    await setup.query('rollback')
    await setup.query('begin')
    for (const table of ['wc_v2_audit', 'wc_v2_active_reservations', 'wc_v2_assignments', 'wc_v2_orders', 'wc_v2_members', 'wc_v2_people', 'wc_v2_trades', 'wc_v2_teams', 'wc_v2_gate']) {
      await setup.query(`delete from public.${table} where workspace_id=$1`, [workspace])
    }
    await setup.query('commit')
  }
  await Promise.allSettled([setup.end(), first.end(), second.end()])
}
