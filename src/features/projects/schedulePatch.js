const oldValue = (assignment) => ({
  person_id: assignment.personId,
  role: assignment.role,
  trade_tag: assignment.trade || '',
  start_date: assignment.segmentStart,
  end_date: assignment.segmentEnd,
})

export function requiresWholeProjectSave(beforeAssignments, afterAssignments) {
  const before = new Map(beforeAssignments.map((item) => [item.id, item]))
  return afterAssignments.some((next) => {
    const previous = before.get(next.id)
    return !previous || previous.role !== next.role || (previous.trade || '') !== (next.trade || '') || (previous.note || '') !== (next.note || '')
  })
}

export function buildSchedulePatches(beforeAssignments, afterAssignments) {
  const before = new Map(beforeAssignments.map((item) => [item.id, item]))
  const after = new Map(afterAssignments.map((item) => [item.id, item]))
  const added = afterAssignments.filter((item) => !before.has(item.id))
  if (added.length) throw new Error('当前增量接口不支持新增班次，请新建工单或等待接口升级。')

  const patches = []
  for (const previous of beforeAssignments) {
    const next = after.get(previous.id)
    if (!next) {
      patches.push({ action: 'cancel_shift', shift_id: previous.id, old: oldValue(previous), new: {} })
      continue
    }
    if (previous.personId !== next.personId) {
      patches.push({ action: 'replace_assignee', shift_id: previous.id, old: oldValue(previous), new: { person_id: next.personId } })
    }
    if (previous.segmentStart !== next.segmentStart || previous.segmentEnd !== next.segmentEnd) {
      if (previous.personId !== next.personId) throw new Error('一次保存不能同时改派人员和调整同一班次日期，请分两次操作。')
      patches.push({ action: 'update_window', shift_id: previous.id, old: oldValue(previous), new: { start_date: next.segmentStart, end_date: next.segmentEnd } })
    }
    if (previous.role !== next.role || (previous.trade || '') !== (next.trade || '') || (previous.note || '') !== (next.note || '')) {
      throw new Error('当前增量接口不支持修改班次角色、工种或备注。')
    }
  }
  if (patches.length > 20) throw new Error('一次最多修改 20 条班次，请分批保存。')
  return patches
}

