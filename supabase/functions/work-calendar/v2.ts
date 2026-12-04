import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.118.0'

type AdminClient = ReturnType<typeof createClient<any>>
type Reply = (body: unknown, status?: number) => Response

const commands = new Set([
  'import_roster', 'resolve_import', 'save_draft', 'publish',
  'request_change', 'approve_change', 'lock', 'lock_note',
  'set_staffing_rule',
  'provision_team', 'provision_trade', 'provision_member', 'deactivate_member',
])
const queries = new Map([
  ['read', 'bootstrap'],
  ['report', 'report'],
  ['quarantine', 'quarantine'],
  ['audit', 'audit'],
])

function responseStatus(code: string): number {
  if (code === 'FORBIDDEN' || code === 'NOT_ALLOWLISTED') return 403
  if (code === 'UNAUTHORIZED') return 401
  if (code === 'NOT_FOUND' || code === 'ORDER_NOT_FOUND' || code === 'PERSON_NOT_FOUND') return 404
  if (code === 'REVISION_MISMATCH' || code === 'INVALID_STATE' || code === 'LOCKED') return 409
  if (code === 'INTERNAL_ERROR') return 500
  return 422
}

// 企业版入口只接受已验证的网页用户；角色和班组以数据库记录为准。
export async function handleEnterpriseRequest(
  req: Request,
  admin: AdminClient,
  workspaceId: string,
  reply: Reply,
): Promise<Response> {
  if (req.method !== 'POST') return reply({ error: 'METHOD_NOT_ALLOWED' }, 405)
  if (req.headers.has('x-work-calendar-key') || req.headers.has('x-work-calendar-key-id')) {
    return reply({ error: 'SKILL_KEY_DISABLED' }, 403)
  }
  const authorization = req.headers.get('authorization') || ''
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization)
  if (!match) return reply({ error: 'UNAUTHORIZED' }, 401)
  const { data: userData, error: authError } = await admin.auth.getUser(match[1])
  if (authError || !userData.user?.id || !userData.user.email) {
    return reply({ error: 'UNAUTHORIZED' }, 401)
  }
  const { data: member, error: memberError } = await admin.from('wc_v2_members')
    .select('role,team_id,person_id,is_active')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userData.user.id)
    .maybeSingle()
  if (memberError) return reply({ error: 'INTERNAL_ERROR' }, 500)
  if (!member?.is_active || !['worker', 'supervisor', 'project_manager', 'system_admin'].includes(member.role) ||
    (member.role === 'worker' && !member.person_id) ||
    (member.role === 'supervisor' && !member.team_id)) {
    return reply({ error: 'FORBIDDEN' }, 403)
  }

  let body: unknown
  let raw: string
  try { raw = await req.text() } catch { return reply({ error: 'INVALID_PAYLOAD' }, 400) }
  if (new TextEncoder().encode(raw).byteLength > 64 * 1024) return reply({ error: 'PAYLOAD_TOO_LARGE' }, 413)
  try { body = JSON.parse(raw) } catch { return reply({ error: 'INVALID_PAYLOAD' }, 400) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ error: 'INVALID_PAYLOAD' }, 400)
  const input = body as Record<string, unknown>
  const action = input.action
  if (typeof action !== 'string') return reply({ error: 'INVALID_ACTION' }, 400)
  if (!queries.has(action) && !commands.has(action)) return reply({ error: 'INVALID_ACTION' }, 400)
  if (action === 'report' && (typeof input.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month))) {
    return reply({ error: 'INVALID_MONTH' }, 400)
  }

  // 命令 RPC 在同一事务中复核 actor 的成员关系、班组和操作权限。
  const args = queries.has(action)
    ? { p_workspace_id: workspaceId, p_actor_user_id: userData.user.id, p_query: queries.get(action), p_scope: input }
    : { p_workspace_id: workspaceId, p_actor_user_id: userData.user.id, p_command: action, p_body: input }
  const rpcName = queries.has(action) ? 'work_calendar_v2_read' : 'work_calendar_v2_command'
  const { data, error } = await admin.rpc(rpcName, args)
  if (error) return reply({ error: 'INTERNAL_ERROR' }, 500)
  if (!data || typeof data !== 'object' || Array.isArray(data)) return reply({ error: 'INTERNAL_ERROR' }, 500)
  const result = data as Record<string, unknown>
  if (result.status !== 'OK') {
    const code = typeof result.status === 'string' ? result.status : 'INTERNAL_ERROR'
    return reply({ ...result, error: code }, responseStatus(code))
  }
  return reply(result)
}
