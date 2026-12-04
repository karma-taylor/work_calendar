import { isApiKeyUsable, validDate } from '../supabase/functions/work-calendar/policy.ts'

Deno.test('日期必须真实存在', () => {
  if (!validDate('2026-02-28') || validDate('2026-02-31') || validDate('0000-01-01')) {
    throw new Error('日期校验不正确')
  }
})

Deno.test('已撤销或过期的 Key 不可用', () => {
  const active = { is_active: true, revoked_at: null, expires_at: null }
  if (!isApiKeyUsable(active)) throw new Error('有效 Key 被拒绝')
  if (isApiKeyUsable({ ...active, revoked_at: '2026-10-01T00:00:00Z' })) throw new Error('已撤销 Key 仍可用')
  if (isApiKeyUsable({ ...active, expires_at: '2026-01-01T00:00:00Z' }, Date.parse('2026-02-01T00:00:00Z'))) throw new Error('过期 Key 仍可用')
})
