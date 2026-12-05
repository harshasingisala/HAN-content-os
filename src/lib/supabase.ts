import { createClient } from '@supabase/supabase-js'
import type { Database } from './database'
import { isAllowedSupabaseUrl } from './supabase-url'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const projectRef = import.meta.env.VITE_SUPABASE_PROJECT_REF

function isPublicKey(value: unknown) {
  if (typeof value !== 'string') return false
  if (value.startsWith('sb_publishable_')) return true
  try { return JSON.parse(atob(value.split('.')[1])).role === 'anon' } catch { return false }
}

export const supabase = isAllowedSupabaseUrl(url, projectRef) && isPublicKey(key)
  ? createClient<Database>(url, key)
  : null
