import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { errorMessage, timezoneOptions } from '../lib/domain'

export function Notice({ error }: { error: unknown }) {
  return error ? <p className="notice error" role="alert">{errorMessage(error)}</p> : null
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel"><h2>{title}</h2>{children}</section>
}

export function ActionForm({ onSave, children, label, success = 'Saved.', reset = true, disabled = false }:
  { onSave: (values: FormData) => Promise<unknown>; children?: ReactNode; label: string; success?: string; reset?: boolean; disabled?: boolean }) {
  const cache = useQueryClient()
  const [pending, setPending] = useState(false)
  const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null)
  return <form onSubmit={async event => {
    event.preventDefault()
    if (pending || disabled) return
    const form = event.currentTarget
    const values = new FormData(form)
    setPending(true)
    setOutcome(null)
    try {
      await onSave(values)
      if (reset) form.reset()
      setOutcome({ ok: true, message: success })
    } catch (error) {
      setOutcome({ ok: false, message: errorMessage(error) })
    } finally {
      await cache.invalidateQueries()
      setPending(false)
    }
  }}>
    <fieldset disabled={pending || disabled}>{children}<button className="primary" type="submit">{pending ? 'Saving…' : label}</button></fieldset>
    {outcome && <p className={outcome.ok ? 'notice success' : 'notice error'} role={outcome.ok ? 'status' : 'alert'}>{outcome.message}</p>}
  </form>
}

export const value = (form: FormData, key: string) => String(form.get(key) ?? '')

export function TimezoneField({ initial = 'UTC' }: { initial?: string }) {
  const id = useId()
  return <label>Client timezone
    <input name="timezone" list={id} defaultValue={initial} required maxLength={100} />
    <datalist id={id}>{timezoneOptions.map(zone => <option key={zone} value={zone} />)}</datalist>
  </label>
}
