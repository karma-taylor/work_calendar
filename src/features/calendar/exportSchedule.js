import { getProjectAssignments } from '../projects/projectDomain.js'

const FORMULA_PREFIX = /^[=+\-@\t\r]/

export function sanitizeExcelCell(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' || typeof value === 'boolean') return value
  const text = String(value)
  return FORMULA_PREFIX.test(text) ? `'${text}` : text
}

function pad2(num) {
  return String(num).padStart(2, '0')
}

function formatMonthRange(year, monthIndex) {
  const monthNumber = monthIndex + 1
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const monthPrefix = `${year}-${pad2(monthNumber)}`
  const dates = []
  for (let day = 1; day <= daysInMonth; day += 1) {
    dates.push(`${monthPrefix}-${pad2(day)}`)
  }
  return {
    monthPrefix,
    monthStart: dates[0],
    monthEnd: dates[dates.length - 1],
    dates,
  }
}

function overlaps(aStart, aEnd, bStart, bEnd) {
  return Boolean(aStart && aEnd && bStart && bEnd && aStart <= bEnd && bStart <= aEnd)
}

function clampDays(start, end, monthStart, monthEnd) {
  if (!overlaps(start, end, monthStart, monthEnd)) return []
  const clampedStart = start > monthStart ? start : monthStart
  const clampedEnd = end < monthEnd ? end : monthEnd
  const startDay = Number(clampedStart.slice(8, 10))
  const endDay = Number(clampedEnd.slice(8, 10))
  const prefix = clampedStart.slice(0, 8)
  const days = []
  for (let day = startDay; day <= endDay; day += 1) {
    days.push(`${prefix}${pad2(day)}`)
  }
  return days
}

export function buildMonthlyScheduleExportData({
  year,
  month,
  projects = [],
  managers = [],
  workers = [],
}) {
  const { monthPrefix, monthStart, monthEnd, dates } = formatMonthRange(year, month)
  const allPeople = [
    ...managers.map((person) => ({ ...person, roleLabel: '管理人员', role: 'manager' })),
    ...workers.map((person) => ({ ...person, roleLabel: '工人', role: 'worker' })),
  ]
  const peopleById = new Map(allPeople.map((person) => [person.id, person]))
  const monthProjects = projects
    .filter((project) => overlaps(project?.startDate, project?.endDate, monthStart, monthEnd))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id))

  const summaryRows = [
    ['工单ID', '工单名称', '开始日期', '结束日期', '当月覆盖天数', '管理人员(化名)', '工人人数', '涉及工种'],
  ]

  // Map: personId -> Map(date -> Set(projectName))
  const scheduleByPerson = new Map()

  for (const project of monthProjects) {
    const coveredDays = clampDays(project.startDate, project.endDate, monthStart, monthEnd)
    const assignments = getProjectAssignments(project)
    const managerNames = new Set()
    const workerIds = new Set()
    const trades = new Set()

    for (const assignment of assignments) {
      const person = peopleById.get(assignment.personId)
      const alias = person ? `${person.name}(${person.sourceSheet})` : assignment.personId
      if (assignment.role === 'manager') {
        managerNames.add(alias)
      } else {
        workerIds.add(assignment.personId)
        if (assignment.trade) trades.add(assignment.trade)
        else if (person?.tradeTag) trades.add(person.tradeTag)
      }

      const activeDays = clampDays(
        assignment.segmentStart || project.startDate,
        assignment.segmentEnd || project.endDate,
        monthStart,
        monthEnd,
      )
      if (!activeDays.length) continue
      let personDays = scheduleByPerson.get(assignment.personId)
      if (!personDays) {
        personDays = new Map()
        scheduleByPerson.set(assignment.personId, personDays)
      }
      for (const day of activeDays) {
        let projectSet = personDays.get(day)
        if (!projectSet) {
          projectSet = new Set()
          personDays.set(day, projectSet)
        }
        projectSet.add(project.name)
      }
    }

    summaryRows.push([
      sanitizeExcelCell(project.id),
      sanitizeExcelCell(project.name),
      sanitizeExcelCell(project.startDate),
      sanitizeExcelCell(project.endDate),
      coveredDays.length,
      sanitizeExcelCell([...managerNames].join('、') || '未安排'),
      workerIds.size,
      sanitizeExcelCell([...trades].join('、') || '—'),
    ])
  }

  const dayHeaders = dates.map((date) => `${Number(date.slice(8, 10))}日`)
  const matrixRows = [
    ['化名', '匿名ID', '角色', '来源公司', '工种/岗位', '当月已排天数', ...dayHeaders],
  ]

  const orderedPeople = [...allPeople].sort((a, b) => {
    const aDays = scheduleByPerson.get(a.id)?.size || 0
    const bDays = scheduleByPerson.get(b.id)?.size || 0
    return bDays - aDays || a.role.localeCompare(b.role) || a.id.localeCompare(b.id)
  })

  for (const person of orderedPeople) {
    const personDays = scheduleByPerson.get(person.id)
    const scheduledDaysCount = personDays ? personDays.size : 0
    const cells = dates.map((date) => {
      const names = personDays?.get(date)
      return names ? sanitizeExcelCell([...names].join(' / ')) : ''
    })
    matrixRows.push([
      sanitizeExcelCell(person.name),
      sanitizeExcelCell(person.id),
      person.roleLabel,
      sanitizeExcelCell(person.sourceSheet || ''),
      sanitizeExcelCell(person.tradeTag || ''),
      scheduledDaysCount,
      ...cells,
    ])
  }

  return {
    fileName: `排班总表_${monthPrefix}_脱敏版.xlsx`,
    monthPrefix,
    summaryRows,
    matrixRows,
    projectCount: monthProjects.length,
    staffCount: orderedPeople.length,
  }
}

export async function exportMonthlyScheduleWorkbook(options) {
  const payload = buildMonthlyScheduleExportData(options)
  const XLSX = await import('xlsx')
  const workbook = XLSX.utils.book_new()
  const summarySheet = XLSX.utils.aoa_to_sheet(payload.summaryRows)
  const matrixSheet = XLSX.utils.aoa_to_sheet(payload.matrixRows)
  XLSX.utils.book_append_sheet(workbook, summarySheet, '工单汇总')
  XLSX.utils.book_append_sheet(workbook, matrixSheet, '人员排班矩阵')
  XLSX.writeFile(workbook, payload.fileName)
  return payload
}
