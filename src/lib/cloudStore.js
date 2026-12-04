import { createClient } from '@supabase/supabase-js'
import { isDemoMode } from './demoMode'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY
const apiUrl = import.meta.env.VITE_WORK_CALENDAR_API_URL || (supabaseUrl ? `${supabaseUrl}/functions/v1/work-calendar` : '')
const hasCloudConfig = Boolean(supabaseUrl || supabaseAnonKey || import.meta.env.VITE_WORK_CALENDAR_API_URL)
const configuredMode = import.meta.env.VITE_APP_MODE || (import.meta.env.DEV && !hasCloudConfig ? 'local' : 'cloud')
const appMode = isDemoMode ? 'demo' : configuredMode
const configurationError = !['local', 'cloud', 'enterprise'].includes(configuredMode)
  ? 'VITE_APP_MODE 必须为 local、cloud 或 enterprise'
  : ['cloud', 'enterprise'].includes(appMode) && (!supabaseUrl || !supabaseAnonKey || !apiUrl)
    ? '云端排班配置不完整'
    : ''
const cloudEnabled = appMode === 'cloud' || appMode === 'enterprise'
let client
let projectsRevision = null
let staffRevision = null
const emptyCapabilities = { role: null, canSchedule: false, canManageRoster: false, canViewMetrics: false }
let capabilities = emptyCapabilities

export function resetCloudState() {
  projectsRevision = null
  staffRevision = null
  capabilities = emptyCapabilities
}

function getClient() {
  if (configurationError) throw new Error(configurationError)
  if (!cloudEnabled) return null
  if (!client) client = createClient(supabaseUrl, supabaseAnonKey)
  return client
}

async function post(action, payload = {}) {
  return request('', 'POST', { action, ...payload })
}

async function request(path, method, payload) {
  const headers = { 'Content-Type': 'application/json' }
  const { data: { session } } = await getClient().auth.getSession()
  if (!session?.access_token) throw new Error('请先通过邮箱链接登录后再使用云端排班。')
  headers.Authorization = `Bearer ${session.access_token}`
  if (method === 'GET') delete headers['Content-Type']
  const response = await fetch(`${apiUrl}${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(payload) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(result.error || '云端请求失败')
    error.code = result.error
    error.revision = result.revision
    throw error
  }
  return result
}

function isValidWorkspacePayload(result) {
  return (
    Array.isArray(result?.projects) &&
    Array.isArray(result?.staff?.managers) &&
    Array.isArray(result?.staff?.workers) &&
    typeof result?.capabilities?.canSchedule === 'boolean' &&
    typeof result?.capabilities?.canManageRoster === 'boolean'
  )
}

export function acceptCloudWorkspaceSnapshot(result) {
  if (!isValidWorkspacePayload(result)) {
    throw new Error('云端返回了无效的排班数据。')
  }
  projectsRevision = result.revision
  staffRevision = result.staffRevision
  capabilities = result.capabilities
  return result
}

async function readState() {
  try {
    const result = await post('read', { scope: { full: true } })
    return acceptCloudWorkspaceSnapshot(result)
  } catch (error) {
    resetCloudState()
    throw error
  }
}

/** 后台静默拉取最新云端快照，不修改当前内存 revision，失败也不清空本地状态。 */
export async function pollWorkspaceFromCloud() {
  const result = await post('read', { scope: { full: true } })
  if (!isValidWorkspacePayload(result)) {
    throw new Error('云端返回了无效的排班数据。')
  }
  return result
}

export function getCloudRevisions() {
  return { projectsRevision, staffRevision }
}

function acceptRevision(result) {
  projectsRevision = result.revision
  return result
}

export function isCloudEnabled() { return cloudEnabled }
export function getAppMode() { return appMode }
export function getCloudConfigurationError() { return configurationError }
export function getCloudAuthClient() { return getClient() }
export function getCloudCapabilities() { return capabilities }
export async function loadWorkspaceFromCloud() { return readState() }
export async function createProjectInCloud(project) { return acceptRevision(await post('create_project', { project, expectedRevision: projectsRevision })) }
export async function updateProjectInCloud(project) { return acceptRevision(await post('update_project', { project, expectedRevision: projectsRevision })) }
export async function deleteProjectsInCloud(deleteProjectIds) { return acceptRevision(await post('delete_projects', { deleteProjectIds, expectedRevision: projectsRevision })) }
export async function saveStaffToCloud(staff) {
  const payload = { managers: staff.managers || [], workers: staff.workers || [] }
  const result = await post('apply_staff', { staff: payload, expectedRevision: staffRevision })
  staffRevision = result.revision
  return result
}
export async function previewProjectInCloud(mutation, payload) { return post('preview', { mutation, ...payload, expectedRevision: projectsRevision }) }

/** 只读取班次修改需要的人员和日期范围。 */
export async function readScheduleScope({ personIds, start, end }) {
  const query = new URLSearchParams({ start, end })
  for (const personId of personIds) query.append('person_id', personId)
  return request(`/schedule?${query.toString()}`, 'GET')
}

/** 预览班次修改，不写入数据库。 */
export async function previewSchedulePatch(payload) {
  return request('/schedule/preview', 'POST', payload)
}

/** 应用已确认的班次修改。 */
export async function applySchedulePatch(payload) {
  const result = await request('/schedule', 'PATCH', payload)
  projectsRevision = result.revision
  return result
}
