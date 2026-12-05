const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function isAllowedSupabaseUrl(value: unknown, projectRef: unknown) {
  try {
    const target = new URL(String(value))
    const clean = !target.username && !target.password && !target.search && !target.hash && target.pathname === '/'
    if (!clean) return false
    if (['http:', 'https:'].includes(target.protocol) && localHosts.has(target.hostname)) return true
    return typeof projectRef === 'string' && /^[a-z0-9]{20}$/.test(projectRef) &&
      target.protocol === 'https:' && target.hostname === `${projectRef}.supabase.co` && !target.port
  } catch {
    return false
  }
}
