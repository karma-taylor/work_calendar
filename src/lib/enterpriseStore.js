import { getCloudAuthClient } from './cloudStore'
export { parseEnterpriseWorkspace, parseRosterTsv, reportRowsToCsv } from './enterpriseDomain'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const endpoint = import.meta.env.VITE_WORK_CALENDAR_API_URL || (supabaseUrl ? `${supabaseUrl}/functions/v1/work-calendar` : '')

export async function enterpriseRequest(action, payload = {}) {
  const { data: { session }, error: sessionError } = await getCloudAuthClient().auth.getSession()
  if (sessionError) throw new Error('登录状态读取失败，请重新登录。')
  if (!session?.access_token) throw new Error('请先登录。')
  const response = await fetch(`${endpoint}/v2`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...payload }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(result.error || '企业排班请求失败')
    error.code = result.error
    error.warnings = result.warnings
    throw error
  }
  return result
}

