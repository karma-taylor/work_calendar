import { enterpriseRouteState } from '../supabase/functions/work-calendar/policy.ts'
import { handleEnterpriseRequest } from '../supabase/functions/work-calendar/v2.ts'

Deno.test('企业版切换前只有旧接口可用，不能提前双写', () => {
  if (enterpriseRouteState(false, false, false) !== 'legacy') throw new Error('旧接口意外关闭')
  if (enterpriseRouteState(false, false, true) !== 'unavailable') throw new Error('企业接口提前开放')
  if (enterpriseRouteState(false, true, false) !== 'legacy') throw new Error('预先启用企业服务时旧接口提前关闭')
  if (enterpriseRouteState(false, true, true) !== 'unavailable') throw new Error('数据库未激活时企业接口开放')
})

Deno.test('数据库激活后旧读写都必须升级', () => {
  if (enterpriseRouteState(true, false, false) !== 'upgrade') throw new Error('激活期间旧接口仍开放')
  if (enterpriseRouteState(true, false, true) !== 'unavailable') throw new Error('运行配置未开启时企业接口开放')
  if (enterpriseRouteState(true, true, false) !== 'upgrade') throw new Error('旧接口仍开放')
  if (enterpriseRouteState(true, true, true) !== 'enterprise') throw new Error('企业接口未开放')
})

Deno.test('企业接口只接受网页 JWT 并从数据库复核成员', async () => {
  let rpcCalls = 0
  const chain = {
    select() { return this },
    eq() { return this },
    async maybeSingle() { return { data: { role: 'worker', person_id: 'staff-1', team_id: null, is_active: true }, error: null } },
  }
  const admin = {
    auth: { async getUser() { return { data: { user: { id: 'verified-user', email: 'worker@example.invalid' } }, error: null } } },
    from() { return chain },
    async rpc(_name: string, args: Record<string, unknown>) {
      rpcCalls += 1
      if (args.p_actor_user_id !== 'verified-user') throw new Error('使用了客户端伪造身份')
      return { data: { status: 'OK', orders: [], people: [] }, error: null }
    },
  } as unknown as Parameters<typeof handleEnterpriseRequest>[1]
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
  const forged = new Request('http://localhost/work-calendar/v2', {
    method: 'POST',
    headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'read', role: 'system_admin', teamId: 'another-team' }),
  })
  const result = await handleEnterpriseRequest(forged, admin, 'default', reply)
  if (result.status !== 200 || rpcCalls !== 1) throw new Error('已验证用户未走数据库权限读取')

  const skill = new Request('http://localhost/work-calendar/v2', {
    method: 'POST',
    headers: { authorization: 'Bearer valid-token', 'x-work-calendar-key': 'old-key' },
    body: JSON.stringify({ action: 'read' }),
  })
  if ((await handleEnterpriseRequest(skill, admin, 'default', reply)).status !== 403 || rpcCalls !== 1) {
    throw new Error('旧 Skill Key 绕过了企业版权限')
  }
})
