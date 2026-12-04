const MS_PER_DAY = 86400000
const MAX_RANGE_DAYS = 366

export function parseUtcDate(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number)
  return Date.UTC(year, month - 1, day)
}

export function formatUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

export function rangeDaysInclusive(start, end) {
  return Math.floor((parseUtcDate(end) - parseUtcDate(start)) / MS_PER_DAY) + 1
}

export function isRangeWithinLimit(start, end, maxDays = MAX_RANGE_DAYS) {
  const days = rangeDaysInclusive(start, end)
  return days >= 1 && days <= maxDays
}

export function monthBounds(dateStr) {
  const [year, month] = dateStr.split('-').map(Number)
  const start = new Date(Date.UTC(year, month - 1, 1))
  const end = new Date(Date.UTC(year, month, 0))
  return {
    start: formatUtcDate(start.getTime()),
    end: formatUtcDate(end.getTime()),
  }
}

export function rangesOverlap(aStart, aEnd, bStart, bEnd) {
  return aStart <= bEnd && bStart <= aEnd
}

function clampRange(aStart, aEnd, bStart, bEnd) {
  if (!rangesOverlap(aStart, aEnd, bStart, bEnd)) return null
  return {
    start: aStart > bStart ? aStart : bStart,
    end: aEnd < bEnd ? aEnd : bEnd,
  }
}

function addDaysToSet(targetSet, start, end) {
  const startMs = parseUtcDate(start)
  const endMs = parseUtcDate(end)
  for (let ms = startMs; ms <= endMs; ms += MS_PER_DAY) {
    targetSet.add(formatUtcDate(ms))
  }
}

function computeMaxConsecutiveDays(dateSet) {
  if (!dateSet.size) return 0
  const sortedMs = [...dateSet].sort().map(parseUtcDate)
  let best = 1
  let current = 1
  for (let index = 1; index < sortedMs.length; index += 1) {
    if (sortedMs[index] - sortedMs[index - 1] === MS_PER_DAY) {
      current += 1
      if (current > best) best = current
    } else {
      current = 1
    }
  }
  return best
}

function normalizeAssignments(project) {
  if (!Array.isArray(project?.assignments)) return []
  return project.assignments
    .filter((item) => item && typeof item === 'object' && typeof item.personId === 'string')
    .map((item) => ({
      id: typeof item.id === 'string' ? item.id : '',
      personId: item.personId,
      role: item.role === 'manager' ? 'manager' : 'worker',
      trade: typeof item.trade === 'string' ? item.trade : '',
      segmentStart: typeof item.segmentStart === 'string' ? item.segmentStart : project.startDate,
      segmentEnd: typeof item.segmentEnd === 'string' ? item.segmentEnd : project.endDate,
    }))
    .filter((item) => item.segmentStart && item.segmentEnd && item.segmentStart <= item.segmentEnd)
}

export function findAvailableStaff(workspace, options) {
  const {
    start,
    end,
    role = 'worker',
    tradeTag = null,
    sourceSheet = null,
    excludePersonIds = [],
    workloadStart,
    workloadEnd,
    limit = 10,
  } = options

  const excluded = new Set(excludePersonIds)
  const staffGroup =
    role === 'manager' ? workspace?.staff?.managers || [] : workspace?.staff?.workers || []
  const projects = Array.isArray(workspace?.projects) ? workspace.projects : []

  const filteredStaff = staffGroup.filter((person) => {
    if (!person || typeof person.id !== 'string' || excluded.has(person.id)) return false
    if (tradeTag && person.tradeTag !== tradeTag) return false
    if (sourceSheet && person.sourceSheet !== sourceSheet) return false
    return true
  })

  const filteredIds = new Set(filteredStaff.map((person) => person.id))
  const conflictsByPerson = new Map()
  const workloadDaysByPerson = new Map()
  const workloadProjectsByPerson = new Map()

  for (const project of projects) {
    const assignments = normalizeAssignments(project)
    for (const assignment of assignments) {
      if (!filteredIds.has(assignment.personId)) continue

      if (rangesOverlap(assignment.segmentStart, assignment.segmentEnd, start, end)) {
        const list = conflictsByPerson.get(assignment.personId) || []
        list.push({
          projectId: project.id,
          projectName: project.name,
          shiftId: assignment.id,
          segmentStart: assignment.segmentStart,
          segmentEnd: assignment.segmentEnd,
        })
        conflictsByPerson.set(assignment.personId, list)
      }

      const clamped = clampRange(
        assignment.segmentStart,
        assignment.segmentEnd,
        workloadStart,
        workloadEnd,
      )
      if (clamped) {
        const daySet = workloadDaysByPerson.get(assignment.personId) || new Set()
        addDaysToSet(daySet, clamped.start, clamped.end)
        workloadDaysByPerson.set(assignment.personId, daySet)

        const projectSet = workloadProjectsByPerson.get(assignment.personId) || new Set()
        projectSet.add(project.id)
        workloadProjectsByPerson.set(assignment.personId, projectSet)
      }
    }
  }

  const available = []
  const busy = []

  for (const person of filteredStaff) {
    const conflicts = conflictsByPerson.get(person.id) || []
    const scheduledDaysInWindow = workloadDaysByPerson.get(person.id)?.size || 0
    const projectCountInWindow = workloadProjectsByPerson.get(person.id)?.size || 0

    if (!conflicts.length) {
      available.push({
        id: person.id,
        name: person.name,
        role,
        sourceSheet: person.sourceSheet,
        tradeTag: person.tradeTag,
        scheduledDaysInWindow,
        projectCountInWindow,
      })
    } else {
      busy.push({
        id: person.id,
        name: person.name,
        sourceSheet: person.sourceSheet,
        tradeTag: person.tradeTag,
        scheduledDaysInWindow,
        conflicts,
      })
    }
  }

  available.sort(
    (a, b) =>
      a.scheduledDaysInWindow - b.scheduledDaysInWindow ||
      a.projectCountInWindow - b.projectCountInWindow ||
      a.id.localeCompare(b.id),
  )

  busy.sort((a, b) => b.conflicts.length - a.conflicts.length || a.id.localeCompare(b.id))

  const slicedAvailable = available.slice(0, limit)

  return {
    revision: workspace?.revision ?? null,
    query: {
      start,
      end,
      role,
      tradeTag,
      sourceSheet,
      workloadStart,
      workloadEnd,
      limit,
    },
    summary: {
      matchedStaffCount: filteredStaff.length,
      availableCount: available.length,
      busyCount: busy.length,
      returnedCount: slicedAvailable.length,
    },
    available: slicedAvailable,
    busyPreview: busy.slice(0, 10),
  }
}

export function summarizeWorkload(workspace, options) {
  const { start, end, groupBy = 'both', consecutiveAlertDays = 6 } = options
  const managers = workspace?.staff?.managers || []
  const workers = workspace?.staff?.workers || []
  const projects = Array.isArray(workspace?.projects) ? workspace.projects : []

  const allPeople = [
    ...managers.map((person) => ({ ...person, role: 'manager' })),
    ...workers.map((person) => ({ ...person, role: 'worker' })),
  ]
  const peopleById = new Map(allPeople.map((person) => [person.id, person]))
  const daysByPerson = new Map()
  const projectsByPerson = new Map()

  const activeProjects = []
  const unassignedProjects = []
  const managerCoverageGaps = []

  for (const project of projects) {
    if (
      !project ||
      typeof project.startDate !== 'string' ||
      typeof project.endDate !== 'string' ||
      !rangesOverlap(project.startDate, project.endDate, start, end)
    ) {
      continue
    }

    activeProjects.push(project)
    const assignments = normalizeAssignments(project)
    const workerDays = new Set()
    const managerDays = new Set()
    let overlappingAssignments = 0

    for (const assignment of assignments) {
      const clamped = clampRange(assignment.segmentStart, assignment.segmentEnd, start, end)
      if (!clamped) continue
      overlappingAssignments += 1

      const personDays = daysByPerson.get(assignment.personId) || new Set()
      addDaysToSet(personDays, clamped.start, clamped.end)
      daysByPerson.set(assignment.personId, personDays)

      const personProjects = projectsByPerson.get(assignment.personId) || new Set()
      personProjects.add(project.id)
      projectsByPerson.set(assignment.personId, personProjects)

      if (assignment.role === 'manager') {
        addDaysToSet(managerDays, clamped.start, clamped.end)
      } else {
        addDaysToSet(workerDays, clamped.start, clamped.end)
      }
    }

    if (overlappingAssignments === 0) {
      unassignedProjects.push({
        projectId: project.id,
        projectName: project.name,
        startDate: project.startDate,
        endDate: project.endDate,
      })
    } else if (workerDays.size > 0) {
      const missingDates = [...workerDays].filter((day) => !managerDays.has(day)).sort()
      if (missingDates.length > 0) {
        managerCoverageGaps.push({
          projectId: project.id,
          projectName: project.name,
          missingManagerDaysCount: missingDates.length,
          sampleMissingDates: missingDates.slice(0, 5),
        })
      }
    }
  }

  let totalPlannedPersonDays = 0
  let scheduledStaffCount = 0
  const personStats = []
  const tradeBuckets = new Map()
  const companyBuckets = new Map()

  const ensureBucket = (map, key, labelKey) => {
    if (!map.has(key)) {
      map.set(key, {
        [labelKey]: key,
        totalStaff: 0,
        scheduledStaff: 0,
        idleStaff: 0,
        scheduledPersonDays: 0,
      })
    }
    return map.get(key)
  }

  for (const person of allPeople) {
    const daySet = daysByPerson.get(person.id) || new Set()
    const scheduledDays = daySet.size
    const maxConsecutiveDays = computeMaxConsecutiveDays(daySet)
    const projectCount = projectsByPerson.get(person.id)?.size || 0

    totalPlannedPersonDays += scheduledDays
    if (scheduledDays > 0) {
      scheduledStaffCount += 1
      personStats.push({
        id: person.id,
        name: person.name,
        role: person.role,
        sourceSheet: person.sourceSheet,
        tradeTag: person.tradeTag,
        scheduledDays,
        maxConsecutiveDays,
        projectCount,
      })
    }

    const tradeKey = person.tradeTag || '未标注'
    const tradeBucket = ensureBucket(tradeBuckets, tradeKey, 'tradeTag')
    tradeBucket.totalStaff += 1
    if (scheduledDays > 0) tradeBucket.scheduledStaff += 1
    else tradeBucket.idleStaff += 1
    tradeBucket.scheduledPersonDays += scheduledDays

    const companyKey = person.sourceSheet || '未知'
    const companyBucket = ensureBucket(companyBuckets, companyKey, 'sourceSheet')
    companyBucket.totalStaff += 1
    if (scheduledDays > 0) companyBucket.scheduledStaff += 1
    else companyBucket.idleStaff += 1
    companyBucket.scheduledPersonDays += scheduledDays
  }

  // Account for any assignment referencing a person missing from current roster snapshot.
  for (const [personId, daySet] of daysByPerson.entries()) {
    if (peopleById.has(personId)) continue
    totalPlannedPersonDays += daySet.size
    scheduledStaffCount += 1
  }

  personStats.sort(
    (a, b) =>
      b.scheduledDays - a.scheduledDays ||
      b.maxConsecutiveDays - a.maxConsecutiveDays ||
      a.id.localeCompare(b.id),
  )

  const consecutiveOverloadAlerts = personStats
    .filter((item) => item.maxConsecutiveDays >= consecutiveAlertDays)
    .sort((a, b) => b.maxConsecutiveDays - a.maxConsecutiveDays || b.scheduledDays - a.scheduledDays)

  const sortBuckets = (buckets, labelKey) =>
    [...buckets.values()].sort(
      (a, b) =>
        b.scheduledPersonDays - a.scheduledPersonDays ||
        b.totalStaff - a.totalStaff ||
        a[labelKey].localeCompare(b[labelKey]),
    )

  const result = {
    revision: workspace?.revision ?? null,
    range: {
      start,
      end,
      calendarDays: rangeDaysInclusive(start, end),
      consecutiveAlertDays,
    },
    overview: {
      activeProjectsCount: activeProjects.length,
      totalStaffCount: allPeople.length,
      scheduledStaffCount,
      idleStaffCount: Math.max(0, allPeople.length - scheduledStaffCount),
      totalPlannedPersonDays,
    },
    busiestStaff: personStats.slice(0, 10),
    risks: {
      unassignedProjects,
      managerCoverageGaps,
      consecutiveOverloadAlerts,
    },
  }

  if (groupBy === 'trade' || groupBy === 'both') {
    result.byTrade = sortBuckets(tradeBuckets, 'tradeTag')
  }
  if (groupBy === 'company' || groupBy === 'both') {
    result.byCompany = sortBuckets(companyBuckets, 'sourceSheet')
  }

  return result
}
