import { useCallback, useEffect, useMemo, useRef, useState, startTransition } from 'react'
import './App.css'
import {
  isCloudEnabled,
  loadWorkspaceFromCloud,
  pollWorkspaceFromCloud,
  acceptCloudWorkspaceSnapshot,
  getCloudRevisions,
  saveStaffToCloud,
  createProjectInCloud,
  updateProjectInCloud,
  deleteProjectsInCloud,
  readScheduleScope,
  previewSchedulePatch,
  applySchedulePatch,
  getCloudCapabilities,
} from './lib/cloudStore'
import { isDemoMode } from './lib/demoMode'
import { demoProjects, demoStaff } from './demoData'
import { buildMonthDays, dayDiff, hasDateOverlap, toDayStart, toInputDate } from './features/calendar/calendarDomain'
import { evaluateCloudSync } from './features/calendar/cloudSync'
import { exportMonthlyScheduleWorkbook } from './features/calendar/exportSchedule'
import { CalendarBoard } from './features/calendar/CalendarBoard'
import { validatePseudonymousRoster } from './features/roster/rosterDomain'
import { parseStaffBuffer, readFileWithProgress, supportsFilePicker } from './features/roster/rosterFile'
import { MultiPeoplePicker } from './features/roster/MultiPeoplePicker'
import { assignmentIdsByRole, buildEditForm, getProjectAssignments, materializeEditAssignments } from './features/projects/projectDomain'
import { buildSchedulePatches, requiresWholeProjectSave } from './features/projects/schedulePatch'
import { idbClearStaffHandle, idbGetStaffHandle, idbSetStaffHandle, PROJECTS_STORAGE_KEY, readStaffCache, STAFF_CACHE_KEY } from './lib/localStore'

const today = new Date()

const getDisplayName = (list, ids) =>
  ids
    .map((id) => {
      const person = list.find((item) => item.id === id)
      return person ? `${person.name}(${person.sourceSheet})` : ''
    })
    .filter(Boolean)
    .join(', ')

const personUniqueKey = (person) => person.id

const createEmptyAssignment = (startDate, endDate) => ({
  id: crypto.randomUUID(),
  personIds: [],
  trade: '',
  segmentStart: startDate,
  segmentEnd: endDate,
  note: '',
})

const getAssignmentsByDay = (project, allPeople) => {
  const rows = getProjectAssignments(project)
  const result = {}
  rows.forEach((row) => {
    if (!row?.segmentStart || !row?.segmentEnd) {
      return
    }
    let cursor = toDayStart(row.segmentStart)
    const end = toDayStart(row.segmentEnd)
    while (cursor <= end) {
      const dayKey = toInputDate(cursor)
      const person = allPeople.find((item) => item.id === row.personId)
      const personLabel = person
        ? `${person.name}(${person.sourceSheet})`
        : `未知人员(${row.personId || '未选择'})`
      const line =
        `${row.role === 'manager' ? '管理' : '工人'} | ${personLabel}` +
        (row.trade ? ` | 工种: ${row.trade}` : '') +
        (row.note ? ` | 备注: ${row.note}` : '')
      if (!result[dayKey]) {
        result[dayKey] = []
      }
      result[dayKey].push(line)
      cursor.setDate(cursor.getDate() + 1)
    }
  })
  return Object.entries(result)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, lines]) => ({
      day,
      lines: Array.from(new Set(lines)),
    }))
}

function App() {
  const [currentYear, setCurrentYear] = useState(today.getFullYear())
  const [currentMonth, setCurrentMonth] = useState(today.getMonth())
  const [managers, setManagers] = useState(() => (isDemoMode ? demoStaff.managers : isCloudEnabled() ? [] : readStaffCache()?.managers ?? []))
  const [workers, setWorkers] = useState(() => (isDemoMode ? demoStaff.workers : isCloudEnabled() ? [] : readStaffCache()?.workers ?? []))
  const [staffFileName, setStaffFileName] = useState(() => (isDemoMode ? '作品集虚构数据' : isCloudEnabled() ? '' : readStaffCache()?.staffFileName ?? ''))
  /** 与本地 Excel 的锁定关系（含缓存的「曾锁定」状态，刷新后从 localStorage 恢复） */
  const [staffFileLocked, setStaffFileLocked] = useState(() => (isDemoMode || isCloudEnabled() ? false : readStaffCache()?.lockIntent ?? false))
  /** 曾锁定但 IndexedDB 句柄失效或权限未通过：名单仍来自缓存，需重新选文件才能自动跟文件同步 */
  const [staffNeedRelink, setStaffNeedRelink] = useState(false)
  const staffHandleRef = useRef(null)
  const staffLastModifiedRef = useRef(0)
  const [staffPollEnabled, setStaffPollEnabled] = useState(false)
  const [projects, setProjects] = useState(() => (isDemoMode ? demoProjects : []))
  /** 避免首屏用空数组覆盖 localStorage（必须在读完缓存后才允许写入） */
  const [projectsHydrated, setProjectsHydrated] = useState(isDemoMode)
  const [showModal, setShowModal] = useState(false)
  const [selectedProject, setSelectedProject] = useState(null)
  const [editingProject, setEditingProject] = useState(false)
  const [editForm, setEditForm] = useState(null)
  /** 侧边栏的筛选关键字（按工单名/管理人员/工人/工种模糊匹配） */
  const [filterKeyword, setFilterKeyword] = useState('')
  /** 开启后点击日历工单条可删除工单 */
  const [deleteMode, setDeleteMode] = useState(false)
  const [capabilities, setCapabilities] = useState(() => getCloudCapabilities())
  const [cloudError, setCloudError] = useState('')
  const [pendingCloudUpdate, setPendingCloudUpdate] = useState(null)
  const [lastSyncedAt, setLastSyncedAt] = useState('')
  const [exportingSchedule, setExportingSchedule] = useState(false)
  const isEditingRef = useRef(false)
  const selectedProjectIdRef = useRef(null)
  const syncInFlightRef = useRef(false)
  const lastSyncCheckRef = useRef(0)
  const canSchedule = !isCloudEnabled() || capabilities.canSchedule
  const canManageRoster = !isCloudEnabled() || capabilities.canManageRoster
  const [form, setForm] = useState({
    name: '',
    startDate: toInputDate(today),
    endDate: toInputDate(today),
    managerIds: [],
    assignments: [],
  })

  const applyStaffResult = useCallback((result, fileName) => {
    if (!result || !Array.isArray(result.managers) || !Array.isArray(result.workers)) {
      console.error('人员名单解析结果异常', result)
      window.alert('人员名单解析结果异常，请重试或检查 Excel。')
      return
    }
    setManagers(result.managers)
    setWorkers(result.workers)
    setStaffFileName(fileName)
    setForm((prev) => ({
      ...prev,
      managerIds: prev.managerIds.filter((id) =>
        result.managers.some((manager) => manager.id === id),
      ),
      assignments: prev.assignments.map((row) => {
        const workerIds = new Set(result.workers.map((person) => person.id))
        return {
          ...row,
          personIds: (row.personIds || []).filter((id) => workerIds.has(id)),
        }
      }),
    }))
  }, [])

  const persistStaffImport = async (result) => {
    if (isDemoMode) return
    validatePseudonymousRoster(result)
    if (isCloudEnabled()) {
      await saveStaffToCloud(result)
    }
  }

  useEffect(() => {
    if (isDemoMode) return undefined
    let cancelled = false
    void (async () => {
      try {
        if (!isCloudEnabled()) {
          const raw = window.localStorage.getItem(PROJECTS_STORAGE_KEY)
          if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed) && !cancelled) setProjects(parsed)
          }
        }
      } catch (error) {
        console.error('读取项目缓存失败', error)
      }

      if (isCloudEnabled()) {
        try {
          const workspace = await loadWorkspaceFromCloud()
          if (!cancelled) {
            setProjects(workspace.projects)
            applyStaffResult(workspace.staff, workspace.staff.staffFileName || '云端名单')
            setStaffFileLocked(Boolean(workspace.staff.lockIntent))
            setCapabilities(workspace.capabilities)
            setCloudError('')
          }
        } catch (error) {
          console.error('读取云端数据失败', error)
          if (!cancelled) {
            setProjects([])
            setManagers([])
            setWorkers([])
            setStaffFileName('')
            setCapabilities({ role: null, canSchedule: false, canManageRoster: false, canViewMetrics: false })
            setCloudError('云端数据读取失败，请检查连接后刷新页面。')
            window.alert(`读取云端数据失败：${error?.message || error}`)
          }
        }
      }

      if (!cancelled) {
        setProjectsHydrated(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [applyStaffResult])

  useEffect(() => {
    isEditingRef.current = showModal || editingProject
  }, [showModal, editingProject])

  useEffect(() => {
    selectedProjectIdRef.current = selectedProject?.id || null
  }, [selectedProject])

  const applyCloudSnapshotToUi = useCallback(
    (workspace, options = {}) => {
      acceptCloudWorkspaceSnapshot(workspace)
      setProjects(workspace.projects)
      applyStaffResult(workspace.staff, workspace.staff.staffFileName || '云端名单')
      setStaffFileLocked(Boolean(workspace.staff.lockIntent))
      setCapabilities(workspace.capabilities)
      setCloudError('')
      setPendingCloudUpdate(null)
      setLastSyncedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
      if (options.updateSelectedProject) {
        setSelectedProject(options.nextSelectedProject ?? null)
      }
    },
    [applyStaffResult],
  )

  useEffect(() => {
    if (isDemoMode || !isCloudEnabled() || !projectsHydrated) {
      return undefined
    }
    let cancelled = false

    const checkCloudUpdate = async (minGapMs = 2000) => {
      if (cancelled || document.visibilityState === 'hidden' || syncInFlightRef.current) {
        return
      }
      const now = Date.now()
      if (now - lastSyncCheckRef.current < minGapMs) {
        return
      }
      syncInFlightRef.current = true
      lastSyncCheckRef.current = now
      try {
        const incoming = await pollWorkspaceFromCloud()
        if (cancelled) return
        const decision = evaluateCloudSync({
          currentRevisions: getCloudRevisions(),
          incoming,
          isEditing: isEditingRef.current,
          selectedProjectId: selectedProjectIdRef.current,
        })
        if (decision.action === 'apply') {
          applyCloudSnapshotToUi(decision.workspace, {
            updateSelectedProject: Boolean(selectedProjectIdRef.current),
            nextSelectedProject: decision.nextSelectedProject,
          })
        } else if (decision.action === 'notify_conflict') {
          setPendingCloudUpdate(decision.pendingWorkspace)
        }
      } catch (error) {
        console.warn('后台检查云端更新失败（已保留当前状态）', error)
      } finally {
        syncInFlightRef.current = false
      }
    }

    const onFocus = () => {
      void checkCloudUpdate(2000)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkCloudUpdate(2000)
      }
    }

    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    const timer = window.setInterval(() => {
      void checkCloudUpdate(10000)
    }, 15000)

    return () => {
      cancelled = true
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(timer)
    }
  }, [projectsHydrated, applyCloudSnapshotToUi])

  const handleApplyPendingCloudUpdate = () => {
    if (!pendingCloudUpdate) return
    const nextSelected = selectedProject
      ? pendingCloudUpdate.projects.find((item) => item.id === selectedProject.id) || null
      : null
    setShowModal(false)
    setEditingProject(false)
    setEditForm(null)
    applyCloudSnapshotToUi(pendingCloudUpdate, {
      updateSelectedProject: Boolean(selectedProject),
      nextSelectedProject: nextSelected,
    })
  }

  const handleExportMonthlySchedule = async () => {
    if (exportingSchedule) return
    setExportingSchedule(true)
    try {
      await exportMonthlyScheduleWorkbook({
        year: currentYear,
        month: currentMonth,
        projects,
        managers,
        workers,
      })
    } catch (error) {
      console.error('导出排班表失败', error)
      window.alert(`导出排班表失败：${error?.message || error}`)
    } finally {
      setExportingSchedule(false)
    }
  }

  useEffect(() => {
    if (isDemoMode || isCloudEnabled() || !projectsHydrated) {
      return
    }
    try {
      window.localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projects))
    } catch (error) {
      console.error('保存项目缓存失败', error)
    }
  }, [projects, projectsHydrated])

  /** 人员名单持久化：刷新即可恢复，不依赖文件系统 API 权限 */
  useEffect(() => {
    if (isDemoMode || isCloudEnabled()) return undefined
    try {
      window.localStorage.setItem(
        STAFF_CACHE_KEY,
        JSON.stringify({
          managers,
          workers,
          staffFileName,
          lockIntent: staffFileLocked,
        }),
      )
    } catch (error) {
      if (error?.name === 'QuotaExceededError') {
        window.alert(
          '人员名单数据超出浏览器存储上限，无法完整保存。请缩小 Excel 行数或清理本站数据后重试。',
        )
      }
      console.error('保存人员名单缓存失败', error)
    }
  }, [managers, workers, staffFileName, staffFileLocked])

  /** 从 IndexedDB 恢复上次锁定的 Excel 文件句柄（用于检测磁盘文件是否更新；失败时仍保留 localStorage 中的名单） */
  useEffect(() => {
    if (isDemoMode || isCloudEnabled() || !('indexedDB' in window)) {
      return undefined
    }
    let cancelled = false
    void (async () => {
      try {
        const handle = await idbGetStaffHandle()
        if (!handle || cancelled) {
          const cached = readStaffCache()
          if (cached?.lockIntent) {
            setStaffNeedRelink(true)
          }
          return
        }
        let perm = await handle.queryPermission({ mode: 'read' })
        if (perm !== 'granted') {
          perm = await handle.requestPermission({ mode: 'read' })
        }
        if (perm !== 'granted' || cancelled) {
          const cached = readStaffCache()
          if (cached?.lockIntent) {
            setStaffNeedRelink(true)
          }
          return
        }
        staffHandleRef.current = handle
        const file = await handle.getFile()
        const buffer = await file.arrayBuffer()
        const result = await parseStaffBuffer(buffer)
        if (cancelled) {
          return
        }
        staffLastModifiedRef.current = file.lastModified
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            startTransition(() => {
              applyStaffResult(result, file.name)
              setStaffFileLocked(true)
              setStaffPollEnabled(true)
              setStaffNeedRelink(false)
            })
          })
        })
      } catch (error) {
        console.error('恢复锁定的人员名单失败', error)
        const cached = readStaffCache()
        if (cached?.lockIntent) {
          setStaffNeedRelink(true)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [applyStaffResult])

  /** 轮询同一文件是否被覆盖保存，变更后自动重新解析（每次从 ref 读句柄，避免「更换锁定」后仍用旧句柄） */
  useEffect(() => {
    if (isDemoMode || !staffPollEnabled) {
      return undefined
    }

    const checkUpdate = async () => {
      const handle = staffHandleRef.current
      if (!handle) {
        return
      }
      try {
        const perm = await handle.queryPermission({ mode: 'read' })
        if (perm !== 'granted') {
          return
        }
        const file = await handle.getFile()
        if (file.lastModified === staffLastModifiedRef.current) {
          return
        }
        staffLastModifiedRef.current = file.lastModified
        const buffer = await file.arrayBuffer()
        const result = await parseStaffBuffer(buffer)
        await persistStaffImport(result)
        requestAnimationFrame(() => {
          startTransition(() => {
            applyStaffResult(result, file.name)
          })
        })
      } catch (error) {
        console.error('检测人员名单更新失败', error)
      }
    }

    const intervalId = window.setInterval(() => {
      void checkUpdate()
    }, 8000)
    const onFocus = () => {
      void checkUpdate()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkUpdate()
      }
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    void checkUpdate()

    return () => {
      window.clearInterval(intervalId)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [staffPollEnabled, applyStaffResult])

  const days = useMemo(
    () => buildMonthDays(currentYear, currentMonth),
    [currentMonth, currentYear],
  )
  const monthTitle = `${currentYear}年 ${currentMonth + 1}月`
  const weekdayHeaders = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
  const weeks = useMemo(
    () => Array.from({ length: 6 }, (_, index) => days.slice(index * 7, index * 7 + 7)),
    [days],
  )
  const allPeople = useMemo(() => [...managers, ...workers], [managers, workers])
  const selectedProjectDayGroups = useMemo(
    () => (selectedProject ? getAssignmentsByDay(selectedProject, allPeople) : []),
    [selectedProject, allPeople],
  )

  const addAssignmentRow = () => {
    setForm((prev) => ({
      ...prev,
      assignments: [...prev.assignments, createEmptyAssignment(prev.startDate, prev.endDate)],
    }))
  }

  const updateAssignmentRow = (rowId, patch) => {
    setForm((prev) => ({
      ...prev,
      assignments: prev.assignments.map((row) => (row.id === rowId ? { ...row, ...patch } : row)),
    }))
  }

  const removeAssignmentRow = (rowId) => {
    setForm((prev) => ({
      ...prev,
      assignments: prev.assignments.filter((row) => row.id !== rowId),
    }))
  }

  const duplicateAssignmentRow = (rowId) => {
    setForm((prev) => {
      const source = prev.assignments.find((row) => row.id === rowId)
      if (!source) {
        return prev
      }
      return {
        ...prev,
        assignments: [
          ...prev.assignments,
          {
            ...source,
            id: crypto.randomUUID(),
            personIds: [...(source.personIds || [])],
          },
        ],
      }
    })
  }

  const applyProjectDateChange = (field, value) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value }
      next.assignments = prev.assignments.map((row) => {
        let segmentStart = row.segmentStart
        let segmentEnd = row.segmentEnd
        if (segmentStart < next.startDate) {
          segmentStart = next.startDate
        }
        if (segmentEnd > next.endDate) {
          segmentEnd = next.endDate
        }
        if (segmentStart > segmentEnd) {
          segmentEnd = segmentStart
        }
        return { ...row, segmentStart, segmentEnd }
      })
      return next
    })
  }

  const closeModal = () => {
    setShowModal(false)
    setForm({
      name: '',
      startDate: toInputDate(today),
      endDate: toInputDate(today),
      managerIds: [],
      assignments: [],
    })
  }

  const applyEditDateChange = (field, value) => {
    setEditForm((prev) => {
      if (!prev) {
        return prev
      }
      const next = { ...prev, [field]: value }
      next.assignments = prev.assignments.map((row) => {
        let segmentStart = row.segmentStart
        let segmentEnd = row.segmentEnd
        if (segmentStart < next.startDate) {
          segmentStart = next.startDate
        }
        if (segmentEnd > next.endDate) {
          segmentEnd = next.endDate
        }
        if (segmentStart > segmentEnd) {
          segmentEnd = segmentStart
        }
        return { ...row, segmentStart, segmentEnd }
      })
      return next
    })
  }

  const updateEditAssignmentRow = (rowId, patch) => {
    setEditForm((prev) => ({
      ...prev,
      assignments: prev.assignments.map((row) => (row.id === rowId ? { ...row, ...patch } : row)),
    }))
  }

  const removeEditAssignmentRow = (rowId) => {
    setEditForm((prev) => ({
      ...prev,
      assignments: prev.assignments.filter((row) => row.id !== rowId),
    }))
  }

  const addEditAssignmentRow = () => {
    setEditForm((prev) => ({
      ...prev,
      assignments: [...prev.assignments, createEmptyAssignment(prev.startDate, prev.endDate)],
    }))
  }

  const duplicateEditAssignmentRow = (rowId) => {
    setEditForm((prev) => {
      const source = prev.assignments.find((row) => row.id === rowId)
      if (!source) {
        return prev
      }
      return {
        ...prev,
        assignments: [
          ...prev.assignments,
          { ...source, id: crypto.randomUUID(), personIds: [...(source.personIds || [])] },
        ],
      }
    })
  }

  const submitProject = async (event) => {
    event.preventDefault()
    if (isDemoMode) {
      window.alert('作品集演示站为只读模式，不会写入任何数据。')
      return
    }
    if (!form.name.trim()) {
      window.alert('请填写工单名称')
      return
    }
    if (form.startDate > form.endDate) {
      window.alert('结束日期不能早于开始日期')
      return
    }
    if (form.managerIds.length === 0) {
      window.alert('请至少选择一位管理人员')
      return
    }

    const workerAssignments = form.assignments.flatMap((row) =>
      (row.personIds || []).map((personId) => ({
        id: crypto.randomUUID(),
        personId,
        role: 'worker',
        trade: workers.find((person) => person.id === personId)?.tradeTag || '未分类',
        segmentStart: row.segmentStart,
        segmentEnd: row.segmentEnd,
        note: row.note || '',
      })),
    )

    const managerAssignments = form.managerIds.map((personId) => ({
      id: crypto.randomUUID(),
      personId,
      role: 'manager',
      trade: '',
      segmentStart: form.startDate,
      segmentEnd: form.endDate,
      note: '',
    }))

    const normalizedAssignments = [...managerAssignments, ...workerAssignments]

    if (normalizedAssignments.length === 0) {
      window.alert('请至少添加一条人员分段安排')
      return
    }

    const invalidAssignment = normalizedAssignments.find((assignment) => {
      if (!assignment.personId) {
        return true
      }
      if (assignment.segmentStart > assignment.segmentEnd) {
        return true
      }
      if (assignment.segmentStart < form.startDate || assignment.segmentEnd > form.endDate) {
        return true
      }
      return false
    })
    if (invalidAssignment) {
      window.alert('人员分段安排有误：请检查人员、时间区间，并确保在工单日期范围内。')
      return
    }

    const peopleById = new Map(
      [...managers, ...workers].map((person) => [person.id, person]),
    )
    const conflictHits = []
    for (const existingProject of projects) {
      const existingAssignments = getProjectAssignments(existingProject)
      for (const currentAssignment of normalizedAssignments) {
        const currentPerson = peopleById.get(currentAssignment.personId)
        if (!currentPerson) {
          continue
        }
        const currentPersonKey = personUniqueKey(currentPerson)
        for (const existingAssignment of existingAssignments) {
          const existingPerson = peopleById.get(existingAssignment.personId)
          if (!existingPerson) {
            continue
          }
          if (personUniqueKey(existingPerson) !== currentPersonKey) {
            continue
          }
          if (
            hasDateOverlap(
              currentAssignment.segmentStart,
              currentAssignment.segmentEnd,
              existingAssignment.segmentStart,
              existingAssignment.segmentEnd,
            )
          ) {
            conflictHits.push({
              personLabel: `${currentPerson.name}(${currentPerson.sourceSheet})`,
              projectName: existingProject.name,
            })
          }
        }
      }
    }

    if (conflictHits.length > 0) {
      const uniqueConflicts = Array.from(
        new Set(conflictHits.map((hit) => `${hit.personLabel} -> ${hit.projectName}`)),
      )
      window.alert(
        `人员冲突：\n${uniqueConflicts.join('\n')}\n\n同一人同一时间不能分配到两个工单。`,
      )
      return
    }

    const managerIds = Array.from(
      new Set(
        normalizedAssignments
          .filter((assignment) => assignment.role === 'manager')
          .map((assignment) => assignment.personId),
      ),
    )
    const workerIds = Array.from(
      new Set(
        normalizedAssignments
          .filter((assignment) => assignment.role === 'worker')
          .map((assignment) => assignment.personId),
      ),
    )

    const nextProject = {
      id: crypto.randomUUID(),
      name: form.name.trim(),
      startDate: form.startDate,
      endDate: form.endDate,
      assignments: normalizedAssignments,
      managerIds,
      workerIds,
      managerEnabled: managerIds.length > 0,
      workerEnabled: workerIds.length > 0,
    }
    try {
      if (isCloudEnabled()) await createProjectInCloud(nextProject)
      setProjects((prev) => [...prev, nextProject])
      closeModal()
    } catch (error) {
      window.alert(error?.code === 'REVISION_MISMATCH' ? '数据已被其他端更新，请刷新后重新创建。' : `创建工单失败：${error?.message || error}`)
    }
  }

  const changeMonth = (offset) => {
    const next = new Date(currentYear, currentMonth + offset, 1)
    setCurrentYear(next.getFullYear())
    setCurrentMonth(next.getMonth())
  }

  const visibleProjects = useMemo(() => {
    const q = filterKeyword.trim().toLowerCase()
    if (!q) {
      return projects
    }
    const peopleById = new Map([...managers, ...workers].map((person) => [person.id, person]))
    return projects.filter((project) => {
      if (project.name?.toLowerCase().includes(q)) {
        return true
      }
      const rows = getProjectAssignments(project)
      return rows.some((row) => {
        const person = peopleById.get(row.personId)
        const personLabel = person ? `${person.name}${person.sourceSheet}` : ''
        return (
          personLabel.toLowerCase().includes(q) ||
          (row.trade || '').toLowerCase().includes(q)
        )
      })
    })
  }, [filterKeyword, projects, managers, workers])

  const currentMonthProjectCount = useMemo(() => {
    const monthStart = new Date(currentYear, currentMonth, 1)
    const monthEnd = new Date(currentYear, currentMonth + 1, 0)
    return projects.filter((project) => {
      const start = toDayStart(project.startDate)
      const end = toDayStart(project.endDate)
      return start <= monthEnd && end >= monthStart
    }).length
  }, [projects, currentMonth, currentYear])

  const getWeekSegments = (week) => {
    const weekStart = toDayStart(week[0].date)
    const weekEnd = toDayStart(week[6].date)
    const intersected = visibleProjects
      .filter((project) => {
        const projectStart = toDayStart(project.startDate)
        const projectEnd = toDayStart(project.endDate)
        return projectStart <= weekEnd && projectEnd >= weekStart
      })
      .map((project) => {
        const projectStart = toDayStart(project.startDate)
        const projectEnd = toDayStart(project.endDate)
        const visibleStart = projectStart > weekStart ? projectStart : weekStart
        const visibleEnd = projectEnd < weekEnd ? projectEnd : weekEnd
        return {
          project,
          startIndex: dayDiff(visibleStart, weekStart),
          endIndex: dayDiff(visibleEnd, weekStart),
          continuedFromPrev: projectStart < weekStart,
          continuedToNext: projectEnd > weekEnd,
        }
      })
      .sort((a, b) => a.startIndex - b.startIndex || b.endIndex - a.endIndex)

    const lanes = []
    return intersected.map((segment) => {
      let laneIndex = lanes.findIndex((lastEnd) => segment.startIndex > lastEnd)
      if (laneIndex === -1) {
        laneIndex = lanes.length
        lanes.push(segment.endIndex)
      } else {
        lanes[laneIndex] = segment.endIndex
      }
      return { ...segment, lane: laneIndex, span: segment.endIndex - segment.startIndex + 1 }
    })
  }

  const pickLockStaffFile = async () => {
    if (!supportsFilePicker()) {
      window.alert(
        '当前浏览器不支持“锁定本地文件”。请使用 Chrome 或 Edge 较新版本，或继续使用「导入人员Excel」。',
      )
      return
    }
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [
          {
            description: 'Excel',
            accept: {
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
              'application/vnd.ms-excel': ['.xls'],
            },
          },
        ],
      })
      const file = await handle.getFile()
      const buffer = await file.arrayBuffer()
      const result = await parseStaffBuffer(buffer)
      await persistStaffImport(result)
      await idbSetStaffHandle(handle)
      staffHandleRef.current = handle
      staffLastModifiedRef.current = file.lastModified
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          startTransition(() => {
            applyStaffResult(result, file.name)
            setStaffFileLocked(true)
            setStaffPollEnabled(true)
            setStaffNeedRelink(false)
          })
        })
      })
    } catch (error) {
      if (error?.name === 'AbortError') {
        return
      }
      window.alert(`锁定失败：${error?.message || error}`)
      console.error(error)
    }
  }

  const clearStaffLock = async () => {
    try {
      staffHandleRef.current = null
      staffLastModifiedRef.current = 0
      setStaffPollEnabled(false)
      setStaffFileLocked(false)
      setStaffNeedRelink(false)
      await idbClearStaffHandle()
    } catch (error) {
      console.error('解除锁定失败', error)
    }
  }

  const handleStaffFile = async (event) => {
    const file = event.target.files?.[0]
    if (!file) {
      return
    }
    try {
      const buffer = await readFileWithProgress(file)
      const result = await parseStaffBuffer(buffer)
      await persistStaffImport(result)
      requestAnimationFrame(() => {
        startTransition(() => {
          setStaffFileLocked(false)
          setStaffNeedRelink(false)
          applyStaffResult(result, file.name)
        })
      })
    } catch (error) {
      window.alert('Excel 解析失败，请检查文件格式')
      console.error(error)
    }
    event.target.value = ''
  }

  const removeProjectById = async (projectId) => {
    if (isDemoMode) {
      window.alert('作品集演示站为只读模式，不会删除数据。')
      return
    }
    try {
      if (isCloudEnabled()) await deleteProjectsInCloud([projectId])
      setProjects((prev) => prev.filter((p) => p.id !== projectId))
      setSelectedProject((prev) => (prev?.id === projectId ? null : prev))
    } catch (error) {
      window.alert(error?.code === 'REVISION_MISMATCH' ? '数据已被其他端更新，请刷新后重新删除。' : `删除工单失败：${error?.message || error}`)
    }
  }

  const confirmDeleteProject = (project) => {
    if (
      !window.confirm(
        `确定删除工单「${project.name}」？\n时间：${project.startDate} ~ ${project.endDate}`,
      )
    ) {
      return
    }
    void removeProjectById(project.id)
  }

  const handleProjectLineClick = (project) => {
    if (deleteMode) {
      confirmDeleteProject(project)
      return
    }
    setSelectedProject(project)
    setEditingProject(false)
    setEditForm(null)
  }

  const startEditProject = () => {
    if (!selectedProject) {
      return
    }
    setEditForm(buildEditForm(selectedProject))
    setEditingProject(true)
  }

  const saveProjectEdit = async () => {
    if (isDemoMode) {
      window.alert('作品集演示站为只读模式，不会保存修改。')
      return
    }
    if (!selectedProject || !editForm) {
      return
    }
    if (!editForm.name.trim()) {
      window.alert('请填写工单名称')
      return
    }
    if (editForm.startDate > editForm.endDate) {
      window.alert('结束日期不能早于开始日期')
      return
    }
    if (editForm.managerIds.length === 0) {
      window.alert('请至少选择一位管理人员')
      return
    }

    const normalizedAssignments = materializeEditAssignments(editForm, workers)
    const invalidAssignment = normalizedAssignments.find((assignment) => {
      if (!assignment.personId) {
        return true
      }
      if (assignment.segmentStart > assignment.segmentEnd) {
        return true
      }
      if (assignment.segmentStart < editForm.startDate || assignment.segmentEnd > editForm.endDate) {
        return true
      }
      return false
    })
    if (invalidAssignment) {
      window.alert('人员分段安排有误：请检查人员、时间区间，并确保在工单日期范围内。')
      return
    }

    const peopleById = new Map([...managers, ...workers].map((person) => [person.id, person]))
    const conflictHits = []
    for (const existingProject of projects) {
      if (existingProject.id === selectedProject.id) {
        continue
      }
      const existingAssignments = getProjectAssignments(existingProject)
      for (const currentAssignment of normalizedAssignments) {
        const currentPerson = peopleById.get(currentAssignment.personId)
        if (!currentPerson) {
          continue
        }
        const currentPersonKey = personUniqueKey(currentPerson)
        for (const existingAssignment of existingAssignments) {
          const existingPerson = peopleById.get(existingAssignment.personId)
          if (!existingPerson) {
            continue
          }
          if (personUniqueKey(existingPerson) !== currentPersonKey) {
            continue
          }
          if (
            hasDateOverlap(
              currentAssignment.segmentStart,
              currentAssignment.segmentEnd,
              existingAssignment.segmentStart,
              existingAssignment.segmentEnd,
            )
          ) {
            conflictHits.push({
              personLabel: `${currentPerson.name}(${currentPerson.sourceSheet})`,
              projectName: existingProject.name,
            })
          }
        }
      }
    }
    if (conflictHits.length > 0) {
      const uniqueConflicts = Array.from(
        new Set(conflictHits.map((hit) => `${hit.personLabel} -> ${hit.projectName}`)),
      )
      window.alert(
        `人员冲突：\n${uniqueConflicts.join('\n')}\n\n同一人同一时间不能分配到两个工单。`,
      )
      return
    }

    const managerIds = assignmentIdsByRole(normalizedAssignments, 'manager')
    const workerIds = assignmentIdsByRole(normalizedAssignments, 'worker')

    const nextProject = {
      ...selectedProject,
      name: editForm.name,
      startDate: editForm.startDate,
      endDate: editForm.endDate,
      managerIds,
      workerIds,
      assignments: normalizedAssignments,
      managerEnabled: managerIds.length > 0,
      workerEnabled: workerIds.length > 0,
    }

    try {
      if (isCloudEnabled()) {
        const beforeAssignments = getProjectAssignments(selectedProject)
        const hasMetadataChanges = selectedProject.name !== nextProject.name || selectedProject.startDate !== nextProject.startDate || selectedProject.endDate !== nextProject.endDate
        const wholeProjectSave = hasMetadataChanges || requiresWholeProjectSave(beforeAssignments, normalizedAssignments)
        if (wholeProjectSave && beforeAssignments.some((previous) => normalizedAssignments.some((next) => next.id === previous.id && next.personId !== previous.personId))) {
          throw new Error('改派人员需单独保存，请先保存工单信息或新增班次。')
        }
        const patches = wholeProjectSave ? null : buildSchedulePatches(beforeAssignments, normalizedAssignments)
        if (patches?.length) {
          const personIds = Array.from(new Set([...beforeAssignments, ...normalizedAssignments].map((item) => item.personId)))
          const start = [selectedProject.startDate, nextProject.startDate].sort()[0]
          const end = [selectedProject.endDate, nextProject.endDate].sort().at(-1)
          const scope = await readScheduleScope({ personIds, start, end })
          const payload = { expectedRevision: scope.revision, patches }
          await previewSchedulePatch(payload)
          if (!window.confirm(`已通过云端校验，将修改 ${patches.length} 条班次。确定应用吗？`)) return
          await applySchedulePatch(payload)
        } else if (wholeProjectSave) {
          await updateProjectInCloud(nextProject)
        }
      }
      setProjects((prev) => prev.map((project) => (project.id === selectedProject.id ? nextProject : project)))
      setSelectedProject(nextProject)
      setEditingProject(false)
      setEditForm(null)
    } catch (error) {
      window.alert(error?.code === 'REVISION_MISMATCH' ? '数据已被其他端更新，请刷新后重新编辑。' : `保存工单失败：${error?.message || error}`)
    }
  }

  return (
    <div className="app-shell">
      <aside className="app-sidebar">
        <div className="sidebar-brand">
          <span className="brand-dot" />
          <span className="brand-name">工作日历</span>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-section-title">筛选</div>
          <input
            className="sidebar-search"
            value={filterKeyword}
            onChange={(event) => setFilterKeyword(event.target.value)}
            placeholder="搜索工单/人员/工种"
          />
          {filterKeyword && (
            <button
              type="button"
              className="secondary-btn small sidebar-clear"
              onClick={() => setFilterKeyword('')}
            >
              清空筛选
            </button>
          )}
        </div>

        <div className="sidebar-section">
          <div className="sidebar-section-title">云端同步</div>
          <div className={`sync-pill ${isDemoMode || isCloudEnabled() ? 'is-on' : 'is-off'}`}>
            <span className="sync-dot" />
            {isDemoMode ? '作品集演示数据' : isCloudEnabled() ? '已启用 Supabase' : '仅本地缓存'}
          </div>
          <div className="sidebar-hint">
            {isDemoMode
              ? '完全虚构的数据，只读展示，不连接生产环境'
              : isCloudEnabled()
              ? '工单与人员名单自动同步并保留快照'
              : '配置 Supabase 后可实现跨设备同步'}
          </div>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-section-title">概览</div>
          <div className="sidebar-stat">
            <span>全部工单</span>
            <strong>{projects.length}</strong>
          </div>
          <div className="sidebar-stat">
            <span>当月覆盖</span>
            <strong>{currentMonthProjectCount}</strong>
          </div>
          <div className="sidebar-stat">
            <span>筛选命中</span>
            <strong>{visibleProjects.length}</strong>
          </div>
        </div>
      </aside>

      <main className="calendar-app">
        <header className="app-header">
        <div className="month-switch">
          <button type="button" onClick={() => changeMonth(-1)}>
            上个月
          </button>
          <h1>{monthTitle}</h1>
          <button type="button" onClick={() => changeMonth(1)}>
            下个月
          </button>
        </div>
        <div className="header-actions">
          <button
            className="secondary-btn"
            type="button"
            disabled={exportingSchedule}
            onClick={() => void handleExportMonthlySchedule()}
          >
            {exportingSchedule ? '导出中...' : '导出本月排班'}
          </button>
          {isDemoMode ? (
            <div className="demo-mode-notice" role="status">公开演示 · 虚构数据 · 只读</div>
          ) : (
            <>
          {canSchedule && <label className="delete-mode-toggle">
            <input
              type="checkbox"
              checked={deleteMode}
              onChange={(event) => setDeleteMode(event.target.checked)}
            />
            删除模式
          </label>}
          {canManageRoster && <button className="lock-btn" type="button" onClick={() => void pickLockStaffFile()}>
            {staffFileLocked ? '更换锁定名单' : '锁定人员名单文件'}
          </button>}
          {canManageRoster && staffFileLocked && (
            <button className="secondary-btn" type="button" onClick={() => void clearStaffLock()}>
              解除锁定
            </button>
          )}
          {canManageRoster && <label className="import-btn">
            导入安全名单
            <input type="file" accept=".xlsx,.xls" onChange={handleStaffFile} />
          </label>}
          {canSchedule && <button className="create-btn" type="button" onClick={() => setShowModal(true)}>
            创建工单
          </button>}
            </>
          )}
        </div>
      </header>
      {cloudError && <div className="staff-relink-banner" role="alert">{cloudError}</div>}
      {pendingCloudUpdate && (
        <div className="staff-relink-banner" role="status">
          云端排班已在其他端（如 WorkBuddy 或其他窗口）更新；为避免覆盖你正在编辑的内容，当前未自动刷新。{' '}
          <button
            className="secondary-btn small"
            type="button"
            onClick={handleApplyPendingCloudUpdate}
          >
            放弃草稿并刷新
          </button>
        </div>
      )}
      {staffNeedRelink && (
        <div className="staff-relink-banner" role="status">
          本地 Excel
          连接已失效或权限未通过，当前显示的是<strong>上次已缓存的名单</strong>。请点击「更换锁定名单」重新选择同一文件，即可恢复自动检测文件更新。
        </div>
      )}
      <p className="staff-tip">
        名单: {staffFileName || '未导入'} | 管理人员 {managers.length} 人 | 工人 {workers.length} 人
        {isDemoMode ? ' | 本站不读取本地文件或云端真实数据' : isCloudEnabled() ? ' | 云端同步已启用（自动检测更新）' : ' | 当前仅本地缓存'}
        {!isDemoMode && isCloudEnabled() && lastSyncedAt ? ` | 已同步 ${lastSyncedAt}` : ''}
        {!isDemoMode && (isCloudEnabled()
          ? staffFileLocked ? ' | 本次会话已锁定名单文件' : ' | 名单从云端读取'
          : staffFileLocked ? ' | 已锁定（刷新保留；保存 Excel 后约 8 秒内自动更新）' : ' | 名单已缓存到本机浏览器（刷新保留）')}
        {!isDemoMode && !staffFileLocked && supportsFilePicker()
          ? ' | 建议点「锁定人员名单文件」关联本地文件'
          : ''}
        {!supportsFilePicker() ? ' | 当前浏览器请用「临时导入Excel」' : ''}
        {deleteMode ? ' | 删除模式已开：点击蓝色工单条即可删除' : ''}
      </p>

      <CalendarBoard
        weekdayHeaders={weekdayHeaders}
        weeks={weeks}
        getWeekSegments={getWeekSegments}
        deleteMode={deleteMode}
        onProjectClick={handleProjectLineClick}
      />

      {showModal && (
        <div className="modal-mask">
          <form className="project-modal" onSubmit={submitProject}>
            <h2>新建工单</h2>

            <label>
              工单名称
              <input
                value={form.name}
                onChange={(event) =>
                  setForm((prev) => ({ ...prev, name: event.target.value }))
                }
                placeholder="请输入工单名称"
              />
            </label>

            <div className="date-row">
              <label>
                开始日期
                <input
                  type="date"
                  value={form.startDate}
                  onChange={(event) => applyProjectDateChange('startDate', event.target.value)}
                />
              </label>
              <label>
                结束日期
                <input
                  type="date"
                  value={form.endDate}
                  onChange={(event) => applyProjectDateChange('endDate', event.target.value)}
                />
              </label>
            </div>

            <fieldset>
              <legend>创建管理人员</legend>
              <div className="selected-inline-tip">
                已选管理人员：
                {form.managerIds.length === 0
                  ? '未选择'
                  : getDisplayName(managers, form.managerIds) || `已选 ${form.managerIds.length} 人`}
              </div>
              {managers.length === 0 ? <div>请先导入人员 Excel</div> : (
                <MultiPeoplePicker
                  options={managers}
                  selectedIds={form.managerIds}
                  onChange={(managerIds) => setForm((prev) => ({ ...prev, managerIds }))}
                  placeholder="选择管理人员（可多选）"
                />
              )}
            </fieldset>

            <fieldset>
              <legend>人员分段安排（推荐）</legend>
              <p className="assignment-tip">
                矩阵安排仅用于工人。每行可一次选择多人；工种会按所选人员自动显示，并设置参与时间段。
              </p>
              <div className="assignment-rows">
                {form.assignments.length === 0 && (
                  <div className="assignment-empty">暂未添加分段安排</div>
                )}
                {form.assignments.map((row) => (
                  <div className="assignment-row" key={row.id}>
                    <MultiPeoplePicker
                      options={workers}
                      selectedIds={row.personIds || []}
                      onChange={(personIds) => updateAssignmentRow(row.id, { personIds })}
                      placeholder="选择工人（可多选）"
                    />
                    <div className="trade-tags">
                      {Array.from(new Set((row.personIds || []).map((id) => workers.find((person) => person.id === id)?.tradeTag || '未分类'))).map((tag) => <span key={tag} className="trade-tag">{tag}</span>)}
                    </div>
                    <input
                      type="date"
                      value={row.segmentStart}
                      min={form.startDate}
                      max={form.endDate}
                      onChange={(event) =>
                        updateAssignmentRow(row.id, { segmentStart: event.target.value })
                      }
                    />
                    <input
                      type="date"
                      value={row.segmentEnd}
                      min={form.startDate}
                      max={form.endDate}
                      onChange={(event) =>
                        updateAssignmentRow(row.id, { segmentEnd: event.target.value })
                      }
                    />
                    <div className="assignment-actions">
                      <button
                        type="button"
                        className="secondary-btn small"
                        onClick={() => duplicateAssignmentRow(row.id)}
                      >
                        复制
                      </button>
                      <button
                        type="button"
                        className="danger-btn small"
                        onClick={() => removeAssignmentRow(row.id)}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <button type="button" className="secondary-btn" onClick={addAssignmentRow}>
                + 添加分段安排
              </button>
            </fieldset>

            <div className="picked-summary">
              <div>
                管理人员: {form.managerIds.length > 0 ? getDisplayName(managers, form.managerIds) : '未选择'}
              </div>
              <div>分段安排: {form.assignments.length} 条</div>
            </div>

            <div className="modal-actions">
              <button type="button" onClick={closeModal}>
                取消
              </button>
              <button className="create-btn" type="submit">
                创建工单
              </button>
            </div>
          </form>
        </div>
      )}

      {selectedProject && (
        <div className="modal-mask">
          <div className="project-modal details-modal">
            <div className="fieldset-head">
              <h2>工单详情</h2>
              {!isDemoMode && canSchedule && <button
                type="button"
                className="secondary-btn small"
                onClick={() => {
                  if (editingProject) {
                    setEditingProject(false)
                    setEditForm(null)
                  } else {
                    startEditProject()
                  }
                }}
              >
                {editingProject ? '退出编辑' : '编辑'}
              </button>}
            </div>
            {editingProject && editForm ? (
              <section key="edit-mode" className="details-mode-body">
                <label>
                  工单名称
                  <input
                    value={editForm.name}
                    onChange={(event) =>
                      setEditForm((prev) => ({ ...prev, name: event.target.value }))
                    }
                  />
                </label>
                <div className="date-row">
                  <label>
                    开始日期
                    <input
                      type="date"
                      value={editForm.startDate}
                      onChange={(event) => applyEditDateChange('startDate', event.target.value)}
                    />
                  </label>
                  <label>
                    结束日期
                    <input
                      type="date"
                      value={editForm.endDate}
                      onChange={(event) => applyEditDateChange('endDate', event.target.value)}
                    />
                  </label>
                </div>
                <fieldset>
                  <legend>管理人员</legend>
                  {managers.length === 0 ? <div>请先导入人员 Excel</div> : (
                    <MultiPeoplePicker
                      options={managers}
                      selectedIds={editForm.managerIds}
                      onChange={(managerIds) => setEditForm((prev) => ({ ...prev, managerIds }))}
                      placeholder="选择管理人员（可多选）"
                    />
                  )}
                </fieldset>
                <fieldset>
                  <legend>工人分段安排</legend>
                  <div className="assignment-rows">
                    {editForm.assignments.length === 0 && (
                      <div className="assignment-empty">暂未添加分段安排</div>
                    )}
                    {editForm.assignments.map((row) => (
                      <div className="assignment-row" key={row.id}>
                        <MultiPeoplePicker
                          options={workers}
                          selectedIds={row.personIds || []}
                          onChange={(personIds) => updateEditAssignmentRow(row.id, { personIds })}
                          placeholder="选择工人（可多选）"
                        />
                        <div className="trade-tags">
                          {Array.from(new Set((row.personIds || []).map((id) => workers.find((person) => person.id === id)?.tradeTag || '未分类'))).map((tag) => <span key={tag} className="trade-tag">{tag}</span>)}
                        </div>
                        <input
                          type="date"
                          value={row.segmentStart}
                          min={editForm.startDate}
                          max={editForm.endDate}
                          onChange={(event) =>
                            updateEditAssignmentRow(row.id, { segmentStart: event.target.value })
                          }
                        />
                        <input
                          type="date"
                          value={row.segmentEnd}
                          min={editForm.startDate}
                          max={editForm.endDate}
                          onChange={(event) =>
                            updateEditAssignmentRow(row.id, { segmentEnd: event.target.value })
                          }
                        />
                        <div className="assignment-actions">
                          <button
                            type="button"
                            className="secondary-btn small"
                            onClick={() => duplicateEditAssignmentRow(row.id)}
                          >
                            复制
                          </button>
                          <button
                            type="button"
                            className="danger-btn small"
                            onClick={() => removeEditAssignmentRow(row.id)}
                          >
                            删除
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                  <button type="button" className="secondary-btn" onClick={addEditAssignmentRow}>
                    + 添加分段安排
                  </button>
                </fieldset>
              </section>
            ) : (
              <section key="view-mode" className="details-mode-body">
                <div className="detail-item">
                  <strong>工单名称:</strong> {selectedProject.name}
                </div>
                <div className="detail-item">
                  <strong>时间:</strong> {selectedProject.startDate} ~ {selectedProject.endDate}
                </div>
                <div className="detail-item">
                  <strong>管理人员:</strong>{' '}
                  {selectedProject.managerIds.length > 0
                    ? getDisplayName(managers, selectedProject.managerIds)
                    : '无'}
                </div>
                <div className="detail-item">
                  <strong>工人:</strong>{' '}
                  {selectedProject.workerIds.length > 0
                    ? getDisplayName(workers, selectedProject.workerIds)
                    : '无'}
                </div>
                <div className="detail-item">
                  <strong>分段安排（按日期分组）:</strong>
                  <div className="assignment-list">
                    {selectedProjectDayGroups.length === 0 && <div>无</div>}
                    {selectedProjectDayGroups.map(({ day, lines }) => (
                      <div key={day} className="assignment-group">
                        <div className="assignment-group-title">{day}</div>
                        {lines.map((line) => (
                          <div key={`${day}-${line}`} className="assignment-list-item">
                            {line}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            )}
            <div className="modal-actions">
              {!isDemoMode && canSchedule && deleteMode && (
                <button
                  className="danger-btn"
                  type="button"
                  onClick={() => confirmDeleteProject(selectedProject)}
                >
                  删除此工单
                </button>
              )}
              {!isDemoMode && canSchedule && editingProject && (
                <button className="create-btn" type="button" onClick={saveProjectEdit}>
                  保存修改
                </button>
              )}
              <button
                className="create-btn"
                type="button"
                onClick={() => {
                  setEditingProject(false)
                  setEditForm(null)
                  setSelectedProject(null)
                }}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
      </main>
    </div>
  )
}

export default App
