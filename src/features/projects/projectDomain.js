export function getProjectAssignments(project) {
  if (Array.isArray(project.assignments)) return project.assignments
  const start = project.startDate
  const end = project.endDate
  return [
    ...(project.managerIds || []).map((personId) => ({ id: `${project.id}-legacy-manager-${personId}`, personId, role: 'manager', trade: '', segmentStart: start, segmentEnd: end, note: '' })),
    ...(project.workerIds || []).map((personId) => ({ id: `${project.id}-legacy-worker-${personId}`, personId, role: 'worker', trade: '', segmentStart: start, segmentEnd: end, note: '' })),
  ]
}

export function buildEditForm(project) {
  const assignments = getProjectAssignments(project)
  const managerAssignments = assignments.filter((item) => item.role === 'manager')
  return {
    name: project.name,
    startDate: project.startDate,
    endDate: project.endDate,
    managerIds: managerAssignments.map((item) => item.personId),
    managerAssignmentIds: Object.fromEntries(managerAssignments.map((item) => [item.personId, item.id])),
    managerAssignments: Object.fromEntries(managerAssignments.map((item) => [item.id, item])),
    assignments: assignments.filter((item) => item.role === 'worker').map((item) => ({
      id: item.id,
      personIds: [item.personId],
      sourcePersonId: item.personId,
      trade: item.trade || '',
      segmentStart: item.segmentStart,
      segmentEnd: item.segmentEnd,
      note: item.note || '',
    })),
  }
}

export function materializeEditAssignments(editForm, workers, makeId = () => crypto.randomUUID()) {
  const retainedManagerIds = new Set(editForm.managerIds.map((personId) => editForm.managerAssignmentIds?.[personId]).filter(Boolean))
  const reusableManagerIds = Object.values(editForm.managerAssignmentIds || {}).filter((id) => !retainedManagerIds.has(id))
  const managerAssignments = editForm.managerIds.map((personId) => {
    const knownId = editForm.managerAssignmentIds?.[personId]
    const id = knownId || reusableManagerIds.shift() || makeId()
    const previous = editForm.managerAssignments?.[id]
    return { id, personId, role: 'manager', trade: '', segmentStart: previous?.segmentStart || editForm.startDate, segmentEnd: previous?.segmentEnd || editForm.endDate, note: previous?.note || '' }
  })
  const workerAssignments = editForm.assignments.flatMap((row) =>
    (row.personIds || []).map((personId) => ({
      id: personId === ((row.personIds || []).includes(row.sourcePersonId) ? row.sourcePersonId : row.personIds[0]) ? row.id : makeId(),
      personId,
      role: 'worker',
      trade: workers.find((person) => person.id === personId)?.tradeTag || '未分类',
      segmentStart: row.segmentStart,
      segmentEnd: row.segmentEnd,
      note: row.note || '',
    })),
  )
  return [...managerAssignments, ...workerAssignments]
}

export function assignmentIdsByRole(assignments, role) {
  return Array.from(new Set(assignments.filter((item) => item.role === role).map((item) => item.personId)))
}
