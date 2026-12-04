import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Db } from '../lib/api'
import { listCalendar } from '../lib/api'
import type { Client, Content } from '../lib/database'
import { calendarMonth, formatLocal, localDate } from '../lib/domain'
import { Empty, Notice } from '../components/forms'

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function Calendar({ db, client, onOpen }: { db: Db; client: Client; onOpen: (item: Content) => void }) {
  const [month, setMonth] = useState(() => localDate(new Date().toISOString(), client.timezone).slice(0, 7))
  const calendar = calendarMonth(month, client.timezone)
  const result = useQuery({
    queryKey: ['calendar', client.id, client.timezone, month],
    queryFn: () => listCalendar(db, client.organization_id, client.id, calendar.start, calendar.end),
  })
  const byDay = new Map<string, Content[]>()
  for (const item of result.data ?? []) {
    const day = localDate(item.scheduled_at, client.timezone)
    const items = byDay.get(day) ?? []
    byDay.set(day, [...items, item])
  }
  const title = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(month + '-01T00:00:00Z'))
  return <section className="panel">
    <div className="section-row"><div><h2>{title}</h2><p className="muted">{client.timezone} · Approved content</p></div>
      <div className="button-row"><button type="button" onClick={() => setMonth(calendar.previous)} aria-label="Previous month">‹</button>
        <button type="button" onClick={() => setMonth(calendar.next)} aria-label="Next month">›</button></div></div>
    <Notice error={result.error} />
    {result.isPending && <p role="status">Loading calendar…</p>}
    {result.data?.length === 0 && <Empty>No approved content this month.</Empty>}
    {result.data?.length === 500 && <p role="status">Showing the first 500 scheduled items this month.</p>}
    <div className="calendar-scroll"><div className="calendar">
      {weekdays.map(day => <span className="weekday" key={day}>{day}</span>)}
      {calendar.days.map(day => <div key={day.key} className={day.inMonth ? 'calendar-day' : 'calendar-day inactive'}>
        <time dateTime={day.key}>{day.number}</time>
        {byDay.get(day.key)?.map(item => <button className="calendar-event" key={item.id} onClick={() => onOpen(item)}>
          <span>{item.title}</span><small>{formatLocal(item.scheduled_at, client.timezone)}</small>
        </button>)}
      </div>)}
    </div></div>
  </section>
}
