import { createClient } from '@supabase/supabase-js'
import type { Database } from './database'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

function isLocalUrl(value: unknown) {
  try {
    const target = new URL(String(value))
    return ['http:', 'https:'].includes(target.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) &&
      !target.username && !target.password && !target.search && !target.hash && target.pathname === '/'
  } catch { return false }
}

function isPublicKey(value: unknown) {
  if (typeof value !== 'string') return false
  if (value.startsWith('sb_publishable_')) return true
  try { return JSON.parse(atob(value.split('.')[1])).role === 'anon' } catch { return false }
}

export const supabase = isLocalUrl(url) && isPublicKey(key) ? createClient<Database>(url, key) : null
