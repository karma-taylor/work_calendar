const datePattern = /^\d{4}-\d{2}-\d{2}$/

export function validDate(value: unknown): value is string {
  if (typeof value !== 'string' || !datePattern.test(value) || value.startsWith('0000-')) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function isApiKeyUsable(
  apiKey: { is_active: boolean; revoked_at: string | null; expires_at: string | null } | null,
  now = Date.now(),
): boolean {
  return Boolean(apiKey && apiKey.is_active && !apiKey.revoked_at && (!apiKey.expires_at || Date.parse(apiKey.expires_at) > now))
}

export function enterpriseRouteState(
  databaseActive: boolean,
  runtimeEnabled: boolean,
  enterprisePath: boolean,
): 'legacy' | 'enterprise' | 'upgrade' | 'unavailable' {
  if (enterprisePath) return databaseActive && runtimeEnabled ? 'enterprise' : 'unavailable'
  if (databaseActive) return 'upgrade'
  return 'legacy'
}
