import assert from 'node:assert/strict'
import XLSX from 'xlsx'
import { parseSafeRosterWorkbook, validatePseudonymousRoster } from '../src/features/roster/rosterDomain.js'
import { buildEditForm, materializeEditAssignments } from '../src/features/projects/projectDomain.js'
import { buildSchedulePatches, requiresWholeProjectSave } from '../src/features/projects/schedulePatch.js'
import { evaluateCloudSync } from '../src/features/calendar/cloudSync.js'
import { buildMonthlyScheduleExportData, sanitizeExcelCell } from '../src/features/calendar/exportSchedule.js'
import { parseEnterpriseWorkspace, parseRosterTsv, reportRowsToCsv } from '../src/lib/enterpriseDomain.js'

const project = {
  id: 'project-1', name: '测试工单', startDate: '2026-10-01', endDate: '2026-10-03',
  assignments: [{ id: 'shift-1', personId: 'staff-worker-1', role: 'worker', trade: '电工', segmentStart: '2026-10-01', segmentEnd: '2026-10-02', note: '' }],
}
const form = buildEditForm(project)
form.assignments[0].segmentEnd = '2026-10-03'
const edited = materializeEditAssignments(form, [{ id: 'staff-worker-1', tradeTag: '电工' }], () => 'unexpected-new-id')
assert.equal(edited[0].id, 'shift-1', '编辑后必须保留稳定班次 ID')
assert.deepEqual(buildSchedulePatches(project.assignments, edited), [{
  action: 'update_window', shift_id: 'shift-1',
  old: { person_id: 'staff-worker-1', role: 'worker', trade_tag: '电工', start_date: '2026-10-01', end_date: '2026-10-02' },
  new: { start_date: '2026-10-01', end_date: '2026-10-03' },
}])

assert.throws(() => validatePseudonymousRoster({ managers: [{ id: '123456', name: '真实姓名', sourceSheet: '江都' }], workers: [] }), /匿名 ID/)
assert.doesNotThrow(() => validatePseudonymousRoster({ managers: [{ id: 'staff-manager-1', name: '青山', sourceSheet: '江都' }], workers: [] }))
assert.throws(() => buildSchedulePatches([], edited), /不支持新增班次/)
assert.equal(requiresWholeProjectSave([], edited), true)
assert.equal(requiresWholeProjectSave(project.assignments, edited), false)
assert.equal(requiresWholeProjectSave(project.assignments, [{ ...edited[0], note: '改备注' }]), true)

const managerProject = { ...project, assignments: [
  { id: 'manager-old', personId: 'staff-manager-1', role: 'manager', trade: '', segmentStart: '2026-10-02', segmentEnd: '2026-10-02', note: '原备注' },
  ...project.assignments,
] }
const managerForm = buildEditForm(managerProject)
managerForm.managerIds.unshift('staff-manager-2')
const managerEdited = materializeEditAssignments(managerForm, [{ id: 'staff-worker-1', tradeTag: '电工' }], () => 'manager-new')
assert.equal(managerEdited.find((item) => item.personId === 'staff-manager-1').id, 'manager-old')
assert.equal(managerEdited.find((item) => item.personId === 'staff-manager-1').segmentStart, '2026-10-02')
assert.equal(managerEdited.find((item) => item.personId === 'staff-manager-2').id, 'manager-new')
managerForm.assignments[0].personIds = ['staff-worker-2', 'staff-worker-1']
const workerReordered = materializeEditAssignments(managerForm, [{ id: 'staff-worker-1', tradeTag: '电工' }, { id: 'staff-worker-2', tradeTag: '电工' }], () => 'worker-new')
assert.equal(workerReordered.find((item) => item.personId === 'staff-worker-1').id, 'shift-1')

const safeWorkbook = XLSX.utils.book_new()
const safeRows = [[], [], []]
safeRows[0][2] = '化名'
safeRows[0][4] = '匿名人员ID'
safeRows[0][5] = '岗位'
safeRows[2][2] = '青山云川'
safeRows[2][4] = `staff-${'a'.repeat(32)}`
safeRows[2][5] = '电工'
XLSX.utils.book_append_sheet(safeWorkbook, XLSX.utils.aoa_to_sheet(safeRows), '江都')
XLSX.utils.book_append_sheet(safeWorkbook, XLSX.utils.aoa_to_sheet([
  ['WORK_CALENDAR_SAFE_ROSTER'], ['version', '1'], ['id_scheme', 'hmac-sha256-v1'], ['record_count', '1'],
]), '__WORK_CALENDAR_SAFE__')
safeWorkbook.Workbook = { Sheets: [{ name: '江都', Hidden: 0 }, { name: '__WORK_CALENDAR_SAFE__', Hidden: 1 }] }
assert.equal(parseSafeRosterWorkbook(safeWorkbook, XLSX).workers[0].id, `staff-${'a'.repeat(32)}`)
const roundTrip = XLSX.read(XLSX.write(safeWorkbook, { bookType: 'xlsx', type: 'buffer' }), { type: 'buffer' })
assert.equal(parseSafeRosterWorkbook(roundTrip, XLSX).workers[0].id, `staff-${'a'.repeat(32)}`)
assert.deepEqual(buildEditForm({ ...project, assignments: [], managerIds: ['staff-manager-1'] }).managerIds, [])

const rawWorkbook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(rawWorkbook, XLSX.utils.aoa_to_sheet(safeRows), '江都')
assert.throws(() => parseSafeRosterWorkbook(rawWorkbook, XLSX), /原始 Excel 已拒绝/)

const realNameRows = safeRows.map((row) => [...row])
realNameRows[2][2] = '张三'
const realNameWorkbook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(realNameWorkbook, XLSX.utils.aoa_to_sheet(realNameRows), '江都')
XLSX.utils.book_append_sheet(realNameWorkbook, safeWorkbook.Sheets.__WORK_CALENDAR_SAFE__, '__WORK_CALENDAR_SAFE__')
realNameWorkbook.Workbook = safeWorkbook.Workbook
assert.throws(() => parseSafeRosterWorkbook(realNameWorkbook, XLSX), /生成规则/)

safeRows[2][0] = '不应保留的数据'
const unsafeWorkbook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(unsafeWorkbook, XLSX.utils.aoa_to_sheet(safeRows), '江都')
XLSX.utils.book_append_sheet(unsafeWorkbook, safeWorkbook.Sheets.__WORK_CALENDAR_SAFE__, '__WORK_CALENDAR_SAFE__')
unsafeWorkbook.Workbook = safeWorkbook.Workbook
assert.throws(() => parseSafeRosterWorkbook(unsafeWorkbook, XLSX), /之外的数据/)
assert.deepEqual(parseRosterTsv('员工编号\t化名\t工种ID\t班组ID\t类别\n1001\t青山\tweld\tteam-a\tworker'), [
  { employeeNo: '1001', alias: '青山', tradeId: 'weld', teamId: 'team-a', category: 'worker' },
])
assert.throws(() => parseRosterTsv('员工编号\t化名\t工种ID\t班组ID\t类别\n1001\t青山\tweld\tteam-a\t错误'), /格式不正确/)
assert.equal(parseEnterpriseWorkspace({ orders: [], people: [], teams: [], trades: [], staffingRules: [], members: [], quarantine: [], changeRequests: [], capabilities: {} }).orders.length, 0)
assert.ok(reportRowsToCsv([{ personId: 'staff-1', alias: '=SUM(1)', projectId: 'order-1', trade: '焊工', days: 2 }]).includes("'=SUM(1)"))

// Cloud auto-sync decision tests
const incomingWorkspace = {
  revision: '2026-10-02T08:00:00.000Z',
  staffRevision: '2026-10-01T08:00:00.000Z',
  projects: [{ id: 'project-1', name: '更新后工单', startDate: '2026-10-01', endDate: '2026-10-03', assignments: [] }],
  staff: { managers: [], workers: [] },
  capabilities: { role: 'scheduler', canSchedule: true, canManageRoster: false, canViewMetrics: false },
}
assert.equal(
  evaluateCloudSync({
    currentRevisions: { projectsRevision: '2026-10-02T08:00:00.000Z', staffRevision: '2026-10-01T08:00:00.000Z' },
    incoming: incomingWorkspace,
    isEditing: false,
  }).action,
  'noop',
)
const appliedSync = evaluateCloudSync({
  currentRevisions: { projectsRevision: '2026-10-01T08:00:00.000Z', staffRevision: '2026-10-01T08:00:00.000Z' },
  incoming: incomingWorkspace,
  isEditing: false,
  selectedProjectId: 'project-1',
})
assert.equal(appliedSync.action, 'apply')
assert.equal(appliedSync.nextSelectedProject.name, '更新后工单')
assert.equal(appliedSync.selectedProjectDeleted, false)
const deletedSync = evaluateCloudSync({
  currentRevisions: { projectsRevision: '2026-10-01T08:00:00.000Z', staffRevision: '2026-10-01T08:00:00.000Z' },
  incoming: incomingWorkspace,
  isEditing: false,
  selectedProjectId: 'removed-project',
})
assert.equal(deletedSync.action, 'apply')
assert.equal(deletedSync.nextSelectedProject, null)
assert.equal(deletedSync.selectedProjectDeleted, true)
assert.equal(
  evaluateCloudSync({
    currentRevisions: { projectsRevision: '2026-10-01T08:00:00.000Z', staffRevision: '2026-10-01T08:00:00.000Z' },
    incoming: incomingWorkspace,
    isEditing: true,
    selectedProjectId: 'project-1',
  }).action,
  'notify_conflict',
)

// Monthly Excel export data tests
assert.equal(sanitizeExcelCell('=SUM(A1)'), "'=SUM(A1)")
assert.equal(sanitizeExcelCell('正常工单'), '正常工单')
const exportData = buildMonthlyScheduleExportData({
  year: 2026,
  month: 9, // October (0-indexed)
  projects: [
    {
      id: 'proj-cross',
      name: '=跨月检修工单',
      startDate: '2026-09-29',
      endDate: '2026-10-03',
      assignments: [
        { id: 's-m1', personId: 'staff-mgr-1', role: 'manager', trade: '', segmentStart: '2026-09-30', segmentEnd: '2026-10-02', note: '' },
        { id: 's-w1', personId: 'staff-w-1', role: 'worker', trade: '电工', segmentStart: '2026-10-01', segmentEnd: '2026-10-03', note: '' },
      ],
    },
    {
      id: 'proj-outside',
      name: '十一月工单',
      startDate: '2026-11-01',
      endDate: '2026-11-05',
      assignments: [],
    },
  ],
  managers: [{ id: 'staff-mgr-1', name: '青山', sourceSheet: 'CSI', tradeTag: '项目经理' }],
  workers: [
    { id: 'staff-w-1', name: '员工甲', sourceSheet: '科林', tradeTag: '电工' },
    { id: 'staff-w-2', name: '员工乙', sourceSheet: '省建', tradeTag: '焊工' },
  ],
})
assert.equal(exportData.fileName, '排班总表_2026-10_脱敏版.xlsx')
assert.equal(exportData.projectCount, 1)
assert.equal(exportData.summaryRows[1][1], "'=跨月检修工单")
assert.equal(exportData.summaryRows[1][4], 3)
assert.equal(exportData.matrixRows[0].length, 6 + 31)
const workerMatrixRow = exportData.matrixRows.find((row) => row[1] === 'staff-w-1')
assert.equal(workerMatrixRow[5], 3)
assert.equal(workerMatrixRow[6], "'=跨月检修工单")
assert.equal(workerMatrixRow[8], "'=跨月检修工单")
assert.equal(workerMatrixRow[9], '')
const exportWb = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(exportWb, XLSX.utils.aoa_to_sheet(exportData.summaryRows), '工单汇总')
XLSX.utils.book_append_sheet(exportWb, XLSX.utils.aoa_to_sheet(exportData.matrixRows), '人员排班矩阵')
assert.ok(XLSX.write(exportWb, { bookType: 'xlsx', type: 'buffer' }).length > 0)

console.log('frontend domain contract: 35 passed')
