import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MCP_ENTRY = path.join(ROOT, 'mcp', 'work-calendar-mcp', 'index.mjs')
const SKILL_PATH = path.join(ROOT, 'integrations', 'workbuddy', 'skills', 'work-calendar', 'SKILL.md')
const EXAMPLE_CONFIG_PATH = path.join(ROOT, 'integrations', 'workbuddy', 'mcp.example.json')
const TEST_KEY_ID = 'test-workbuddy-key'
const TEST_API_KEY = 'super-secret-staging-key-do-not-leak-987654'
const TEST_EVAL_CASE = 'reassign-scoped-read'

const VALID_PATCH = {
  action: 'replace_assignee',
  shift_id: 'shift-7b6d',
  old: {
    person_id: 'staff-worker-018',
    role: 'worker',
    trade_tag: '电工',
    start_date: '2026-08-25',
    end_date: '2026-08-25',
  },
  new: {
    person_id: 'staff-worker-042',
  },
}

const requests = []
let nextPatchBehavior = 'ok'

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const rawBody = await readBody(req)
  const parsedBody = rawBody ? JSON.parse(rawBody) : null
  requests.push({
    method: req.method,
    pathname: url.pathname,
    searchParams: [...url.searchParams.entries()],
    headers: req.headers,
    body: parsedBody,
  })

  res.setHeader('Content-Type', 'application/json')

  if (
    req.headers['x-work-calendar-key-id'] !== TEST_KEY_ID ||
    req.headers['x-work-calendar-key'] !== TEST_API_KEY
  ) {
    res.statusCode = 401
    res.end(JSON.stringify({ error: 'UNAUTHORIZED' }))
    return
  }

  if (req.method === 'GET' && url.pathname === '/work-calendar/schedule') {
    res.statusCode = 200
    res.end(
      JSON.stringify({
        revision: '2026-08-24T10:01:24.382Z',
        shifts: [{ id: 'shift-7b6d', person_id: 'staff-worker-018' }],
        people: [{ id: 'staff-worker-018', name: '员工甲', sourceSheet: '科林', tradeTag: '电工' }],
      }),
    )
    return
  }

  if (req.method === 'POST' && url.pathname === '/work-calendar/schedule/preview') {
    if (nextPatchBehavior === 'conflict') {
      res.statusCode = 422
      res.end(JSON.stringify({ error: 'SCHEDULING_CONFLICT', revision: '2026-08-24T10:01:24.382Z' }))
      return
    }
    if (nextPatchBehavior === 'leak-secret') {
      res.statusCode = 500
      res.end(JSON.stringify({ error: 'INTERNAL_ERROR', detail: `bad key ${TEST_API_KEY}` }))
      return
    }
    res.statusCode = 200
    res.end(JSON.stringify({ ok: true, revision: '2026-08-24T10:01:24.382Z', applied: [VALID_PATCH] }))
    return
  }

  if (req.method === 'PATCH' && url.pathname === '/work-calendar/schedule') {
    if (nextPatchBehavior === 'mismatch') {
      res.statusCode = 409
      res.end(JSON.stringify({ error: 'REVISION_MISMATCH', revision: '2026-08-24T10:05:00.000Z' }))
      return
    }
    res.statusCode = 200
    res.end(JSON.stringify({ ok: true, revision: '2026-08-24T10:02:00.000Z', applied: [VALID_PATCH] }))
    return
  }

  if (req.method === 'POST' && url.pathname === '/work-calendar') {
    if (parsedBody?.action === 'read') {
      res.statusCode = 200
      res.end(
        JSON.stringify({
          projects: [
            {
              id: 'proj-alpha',
              name: '一号站房改造',
              startDate: '2026-08-25',
              endDate: '2026-08-30',
              assignments: [
                {
                  id: 'shift-mgr-1',
                  personId: 'staff-mgr-001',
                  role: 'manager',
                  trade: '',
                  segmentStart: '2026-08-25',
                  segmentEnd: '2026-08-27',
                  note: '',
                },
                {
                  id: 'shift-7b6d',
                  personId: 'staff-worker-018',
                  role: 'worker',
                  trade: '电工',
                  segmentStart: '2026-08-25',
                  segmentEnd: '2026-08-30',
                  note: '',
                },
              ],
            },
            {
              id: 'proj-beta',
              name: '二号配电检修',
              startDate: '2026-08-20',
              endDate: '2026-08-22',
              assignments: [
                {
                  id: 'shift-mgr-2',
                  personId: 'staff-mgr-002',
                  role: 'manager',
                  trade: '',
                  segmentStart: '2026-08-20',
                  segmentEnd: '2026-08-22',
                  note: '',
                },
                {
                  id: 'shift-beta-w1',
                  personId: 'staff-worker-042',
                  role: 'worker',
                  trade: '电工',
                  segmentStart: '2026-08-20',
                  segmentEnd: '2026-08-22',
                  note: '',
                },
              ],
            },
            {
              id: 'proj-empty',
              name: '待排班勘查工单',
              startDate: '2026-08-26',
              endDate: '2026-08-27',
              assignments: [],
            },
          ],
          staff: {
            managers: [
              { id: 'staff-mgr-001', name: '管理甲', sourceSheet: 'CSI', tradeTag: '项目经理' },
              { id: 'staff-mgr-002', name: '管理乙', sourceSheet: '江都', tradeTag: '施工主管' },
            ],
            workers: [
              { id: 'staff-worker-018', name: '员工甲', sourceSheet: '科林', tradeTag: '电工' },
              { id: 'staff-worker-042', name: '员工乙', sourceSheet: '科林', tradeTag: '电工' },
              { id: 'staff-worker-055', name: '员工丙', sourceSheet: '省建', tradeTag: '电工' },
              { id: 'staff-worker-060', name: '员工丁', sourceSheet: '科林', tradeTag: '焊工' },
            ],
          },
          revision: '2026-08-24T10:01:24.382Z',
          staffRevision: '2026-08-24T09:00:00.000Z',
          capabilities: { role: 'scheduler', canSchedule: true, canManageRoster: false, canViewMetrics: false },
        }),
      )
      return
    }
    if (parsedBody?.action === 'preview' || parsedBody?.action === 'delete_projects') {
      res.statusCode = 200
      res.end(JSON.stringify({ ok: true, revision: '2026-08-24T10:03:00.000Z' }))
      return
    }
  }

  res.statusCode = 404
  res.end(JSON.stringify({ error: 'NOT_FOUND' }))
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()

const child = spawn(process.execPath, [MCP_ENTRY], {
  env: {
    ...process.env,
    WORK_CALENDAR_API_URL: `http://127.0.0.1:${port}/work-calendar`,
    WORK_CALENDAR_API_KEY_ID: TEST_KEY_ID,
    WORK_CALENDAR_API_KEY: TEST_API_KEY,
    WORK_CALENDAR_EVALUATION_CASE_ID: TEST_EVAL_CASE,
  },
  stdio: ['pipe', 'pipe', 'pipe'],
})

let stderrOutput = ''
child.stderr.on('data', (chunk) => {
  stderrOutput += chunk.toString('utf8')
})

const rl = readline.createInterface({ input: child.stdout })
const pending = new Map()
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  const waiter = pending.get(msg.id)
  if (waiter) {
    pending.delete(msg.id)
    waiter(msg)
  }
})

let rpcId = 1
function callRpc(method, params) {
  const id = rpcId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`Timed out waiting for RPC ${method}`))
    }, 5000)
    pending.set(id, (msg) => {
      clearTimeout(timer)
      resolve(msg)
    })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

function sendNotification(method, params) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
}

function parseToolPayload(rpcResponse) {
  const text = rpcResponse.result?.content?.[0]?.text
  assert.equal(typeof text, 'string')
  assert.ok(!text.includes(TEST_API_KEY), 'Tool response leaked WORK_CALENDAR_API_KEY')
  return JSON.parse(text)
}

try {
  // 1. Handshake & tool listing
  const init = await callRpc('initialize', { protocolVersion: '2025-03-26', clientInfo: { name: 'workbuddy-test', version: '1.0' } })
  assert.equal(init.result.protocolVersion, '2025-03-26')
  assert.equal(init.result.serverInfo.name, 'work-calendar-mcp')
  sendNotification('notifications/initialized', {})

  const ping = await callRpc('ping', {})
  assert.deepEqual(ping.result, {})

  const listed = await callRpc('tools/list', {})
  const toolNames = listed.result.tools.map((tool) => tool.name)
  assert.deepEqual(toolNames, [
    'read_workspace',
    'read_schedule',
    'preview_schedule_patch',
    'apply_schedule_patch',
    'preview_project_mutation',
    'apply_project_mutation',
    'find_available_staff',
    'summarize_workload',
  ])

  // 2. Read tools & headers
  const wsResp = await callRpc('tools/call', {
    name: 'read_workspace',
    arguments: { start: '2026-08-24', end: '2026-08-31' },
  })
  const wsData = parseToolPayload(wsResp)
  assert.equal(wsData.ok, true)
  assert.equal(wsData.data.capabilities.role, 'scheduler')
  assert.equal(requests.at(-1).headers['x-work-calendar-evaluation-case-id'], TEST_EVAL_CASE)

  const schedResp = await callRpc('tools/call', {
    name: 'read_schedule',
    arguments: { start: '2026-08-25', end: '2026-08-26', personIds: ['staff-worker-018'] },
  })
  const schedData = parseToolPayload(schedResp)
  assert.equal(schedData.ok, true)
  assert.equal(schedData.data.revision, '2026-08-24T10:01:24.382Z')
  assert.deepEqual(requests.at(-1).searchParams, [
    ['start', '2026-08-25'],
    ['end', '2026-08-26'],
    ['person_id', 'staff-worker-018'],
  ])

  // 3. Local guardrails block unconfirmed / invalid writes before hitting server
  const countBeforeGuardrails = requests.length

  const invalidDateResp = await callRpc('tools/call', {
    name: 'read_schedule',
    arguments: { start: '2026-02-30', end: '2026-03-01' },
  })
  assert.equal(invalidDateResp.result.isError, true)
  assert.equal(parseToolPayload(invalidDateResp).error, 'INVALID_SCOPE')

  const unconfirmedPatch = await callRpc('tools/call', {
    name: 'apply_schedule_patch',
    arguments: {
      expectedRevision: '2026-08-24T10:01:24.382Z',
      patches: [VALID_PATCH],
      userConfirmed: false,
    },
  })
  assert.equal(unconfirmedPatch.result.isError, true)
  assert.equal(parseToolPayload(unconfirmedPatch).error, 'CONFIRMATION_REQUIRED')

  const unconfirmedProject = await callRpc('tools/call', {
    name: 'apply_project_mutation',
    arguments: {
      mutation: 'delete_projects',
      expectedRevision: '2026-08-24T10:01:24.382Z',
      deleteProjectIds: ['proj-1'],
    },
  })
  assert.equal(unconfirmedProject.result.isError, true)
  assert.equal(parseToolPayload(unconfirmedProject).error, 'CONFIRMATION_REQUIRED')

  const missingRevisionProject = await callRpc('tools/call', {
    name: 'apply_project_mutation',
    arguments: {
      mutation: 'delete_projects',
      deleteProjectIds: ['proj-1'],
      userConfirmed: true,
    },
  })
  assert.equal(missingRevisionProject.result.isError, true)
  assert.equal(parseToolPayload(missingRevisionProject).error, 'EXPECTED_REVISION_REQUIRED')

  const emptyDeleteProject = await callRpc('tools/call', {
    name: 'apply_project_mutation',
    arguments: {
      mutation: 'delete_projects',
      expectedRevision: '2026-08-24T10:01:24.382Z',
      deleteProjectIds: [],
      userConfirmed: true,
    },
  })
  assert.equal(emptyDeleteProject.result.isError, true)
  assert.equal(parseToolPayload(emptyDeleteProject).error, 'INVALID_DELETE_REQUEST')

  const invalidSourceFilter = await callRpc('tools/call', {
    name: 'find_available_staff',
    arguments: {
      start: '2026-08-25',
      end: '2026-08-25',
      sourceSheet: '未知公司',
    },
  })
  assert.equal(invalidSourceFilter.result.isError, true)
  assert.equal(parseToolPayload(invalidSourceFilter).error, 'INVALID_SCOPE')

  assert.equal(requests.length, countBeforeGuardrails, 'Local guardrails must block requests before network calls')

  // 4. Preview conflict, secret redaction, confirmed patch, and revision mismatch
  nextPatchBehavior = 'conflict'
  const conflictPreview = await callRpc('tools/call', {
    name: 'preview_schedule_patch',
    arguments: { expectedRevision: '2026-08-24T10:01:24.382Z', patches: [VALID_PATCH] },
  })
  assert.equal(conflictPreview.result.isError, true)
  assert.equal(parseToolPayload(conflictPreview).error, 'SCHEDULING_CONFLICT')

  nextPatchBehavior = 'leak-secret'
  const redactedPreview = await callRpc('tools/call', {
    name: 'preview_schedule_patch',
    arguments: { expectedRevision: '2026-08-24T10:01:24.382Z', patches: [VALID_PATCH] },
  })
  assert.equal(redactedPreview.result.isError, true)
  const redactedPayload = parseToolPayload(redactedPreview)
  assert.match(JSON.stringify(redactedPayload), /\[REDACTED\]/)

  nextPatchBehavior = 'ok'
  const okPreview = await callRpc('tools/call', {
    name: 'preview_schedule_patch',
    arguments: { expectedRevision: '2026-08-24T10:01:24.382Z', patches: [VALID_PATCH] },
  })
  assert.equal(okPreview.result.isError, false)
  assert.equal(parseToolPayload(okPreview).ok, true)

  const appliedPatch = await callRpc('tools/call', {
    name: 'apply_schedule_patch',
    arguments: {
      expectedRevision: '2026-08-24T10:01:24.382Z',
      patches: [VALID_PATCH],
      userConfirmed: true,
    },
  })
  assert.equal(appliedPatch.result.isError, false)
  assert.equal(parseToolPayload(appliedPatch).data.revision, '2026-08-24T10:02:00.000Z')
  assert.equal(Object.prototype.hasOwnProperty.call(requests.at(-1).body, 'userConfirmed'), false)

  nextPatchBehavior = 'mismatch'
  const stalePatch = await callRpc('tools/call', {
    name: 'apply_schedule_patch',
    arguments: {
      expectedRevision: '2026-08-24T10:01:24.382Z',
      patches: [VALID_PATCH],
      userConfirmed: true,
    },
  })
  assert.equal(stalePatch.result.isError, true)
  const stalePayload = parseToolPayload(stalePatch)
  assert.equal(stalePayload.status, 409)
  assert.equal(stalePayload.error, 'REVISION_MISMATCH')
  assert.equal(stalePayload.revision, '2026-08-24T10:05:00.000Z')

  // 4b. Smart candidate search & workload summary / risk inspection
  const availResp = await callRpc('tools/call', {
    name: 'find_available_staff',
    arguments: {
      start: '2026-08-25',
      end: '2026-08-25',
      tradeTag: '电工',
    },
  })
  assert.equal(availResp.result.isError, false)
  const availData = parseToolPayload(availResp).data
  assert.equal(availData.summary.matchedStaffCount, 3)
  assert.equal(availData.summary.availableCount, 2)
  assert.equal(availData.summary.busyCount, 1)
  assert.deepEqual(
    availData.available.map((person) => [person.id, person.scheduledDaysInWindow]),
    [
      ['staff-worker-055', 0],
      ['staff-worker-042', 3],
    ],
  )
  assert.equal(availData.busyPreview[0].id, 'staff-worker-018')
  assert.equal(availData.busyPreview[0].conflicts[0].projectId, 'proj-alpha')

  const companyAvailResp = await callRpc('tools/call', {
    name: 'find_available_staff',
    arguments: {
      start: '2026-08-25',
      end: '2026-08-25',
      tradeTag: '电工',
      sourceSheet: '科林',
    },
  })
  assert.equal(companyAvailResp.result.isError, false)
  assert.deepEqual(
    parseToolPayload(companyAvailResp).data.available.map((person) => person.id),
    ['staff-worker-042'],
  )

  const summaryResp = await callRpc('tools/call', {
    name: 'summarize_workload',
    arguments: {
      start: '2026-08-25',
      end: '2026-08-30',
      consecutiveAlertDays: 6,
    },
  })
  assert.equal(summaryResp.result.isError, false)
  const summaryData = parseToolPayload(summaryResp).data
  assert.equal(summaryData.overview.activeProjectsCount, 2)
  assert.equal(summaryData.overview.totalPlannedPersonDays, 9)
  assert.equal(summaryData.overview.scheduledStaffCount, 2)
  assert.equal(summaryData.overview.idleStaffCount, 4)
  assert.deepEqual(
    summaryData.risks.unassignedProjects.map((item) => item.projectId),
    ['proj-empty'],
  )
  assert.equal(summaryData.risks.managerCoverageGaps.length, 1)
  assert.equal(summaryData.risks.managerCoverageGaps[0].projectId, 'proj-alpha')
  assert.equal(summaryData.risks.managerCoverageGaps[0].missingManagerDaysCount, 3)
  assert.deepEqual(summaryData.risks.managerCoverageGaps[0].sampleMissingDates, [
    '2026-08-28',
    '2026-08-29',
    '2026-08-30',
  ])
  assert.equal(summaryData.risks.consecutiveOverloadAlerts.length, 1)
  assert.equal(summaryData.risks.consecutiveOverloadAlerts[0].id, 'staff-worker-018')
  assert.equal(summaryData.risks.consecutiveOverloadAlerts[0].maxConsecutiveDays, 6)
  assert.ok(summaryData.byTrade.some((row) => row.tradeTag === '电工' && row.scheduledPersonDays === 6))
  assert.ok(summaryData.byCompany.some((row) => row.sourceSheet === 'CSI' && row.scheduledPersonDays === 3))

  // 5. WorkBuddy SKILL.md & mcp.example.json contracts
  const skillContent = readFileSync(SKILL_PATH, 'utf8')
  assert.match(skillContent, /^---\r?\nname: work-calendar\r?\n/)
  for (const blockId of ['skillopt-intent-guidance', 'skillopt-draft-copy', 'skillopt-examples']) {
    const blockMatch = skillContent.match(
      new RegExp(`<!-- skillopt:editable:start:${blockId} -->([\\s\\S]*?)<!-- skillopt:editable:end:${blockId} -->`),
    )
    assert.ok(blockMatch, `Missing editable block ${blockId}`)
    assert.ok(blockMatch[1].trim().length <= 1800, `Editable block ${blockId} exceeds 1800 chars`)
  }
  assert.match(skillContent, /REVISION_MISMATCH/)
  assert.match(skillContent, /SCHEDULING_CONFLICT/)
  assert.match(skillContent, /userConfirmed/)
  assert.match(skillContent, /deleteProjectIds/)
  assert.match(skillContent, /find_available_staff/)
  assert.match(skillContent, /summarize_workload/)

  const exampleConfig = JSON.parse(readFileSync(EXAMPLE_CONFIG_PATH, 'utf8'))
  assert.equal(exampleConfig.mcpServers['work-calendar'].command, 'node')
  assert.match(exampleConfig.mcpServers['work-calendar'].env.WORK_CALENDAR_API_KEY, /<.*>/)

  assert.ok(!stderrOutput.includes(TEST_API_KEY), 'stderr leaked WORK_CALENDAR_API_KEY')
  console.log('workbuddy mcp contract checks passed')
} finally {
  child.stdin.end()
  await new Promise((resolve) => child.once('close', resolve))
  rl.close()
  await new Promise((resolve) => server.close(resolve))
}
