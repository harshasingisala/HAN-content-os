import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { attachAsset, data, done, openAsset, transition } from '../lib/api'
import type { Db } from '../lib/api'
import type { Asset, Client, Content, Status } from '../lib/database'
import { assetTypes, clientTimeInput, contentSchema, errorMessage, formatLocal, nextActions, statusNames, taskSchema, utcFromClientTime } from '../lib/domain'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'

export function ContentFields({ item, timezone }: { item?: Content; timezone: string }) {
  return <>
    <label>Content title<input name="title" required maxLength={160} defaultValue={item?.title} /></label>
    <label>Brief<textarea name="brief" maxLength={5000} rows={4} defaultValue={item?.brief} /></label>
    <label>Calendar date and time <small>{timezone}</small><input name="schedule" type="datetime-local" required
      defaultValue={item && clientTimeInput(item.scheduled_at, timezone)} /></label>
  </>
}

export function contentValues(values: FormData, timezone: string) {
  const { title, brief, localTime } = contentSchema.parse({ title: value(values, 'title'), brief: value(values, 'brief'), localTime: value(values, 'schedule') })
  return { title, brief, scheduled_at: utcFromClientTime(localTime, timezone) }
}

export function StatusBadge({ status }: { status: Status }) {
  return <span className={'badge status-' + status}>{statusNames[status]}</span>
}

export function Download({ db, asset }: { db: Db; asset: Asset }) {
  const [state, setState] = useState({ pending: false, error: '' })
  return <><button type="button" disabled={state.pending} onClick={async () => {
    setState({ pending: true, error: '' })
    try { await openAsset(db, asset); setState({ pending: false, error: '' }) }
    catch (error) { setState({ pending: false, error: errorMessage(error) }) }
  }}>{state.pending ? 'Preparing…' : 'Download'}</button>{state.error && <span className="error" role="alert">{state.error}</span>}</>
}

export function ContentDetail({ db, client, id }: { db: Db; client: Client; id: string }) {
  const scope = { organization_id: client.organization_id, client_id: client.id }
  const details = useQuery({
    queryKey: ['content-detail', client.id, id],
    queryFn: async () => {
      const [item, tasks, assets, approvals, team] = await Promise.all([
        db.from('content_items').select('*').eq('client_id', client.id).eq('id', id).single(),
        db.from('tasks').select('*').eq('client_id', client.id).eq('content_id', id).order('created_at').limit(200),
        db.from('asset_versions').select('*').eq('client_id', client.id).eq('content_id', id).order('created_at').limit(200),
        db.from('approvals').select('*').eq('client_id', client.id).eq('content_id', id).order('revision', { ascending: false }).limit(100),
        db.from('team_members').select('*').eq('organization_id', client.organization_id).order('name').limit(200),
      ])
      return { item: data(item), tasks: data(tasks), assets: data(assets), approvals: data(approvals), team: data(team) }
    },
  })
  if (details.isPending) return <p role="status">Loading content…</p>
  if (details.isError) return <Notice error={details.error} />
  const { item, tasks, assets, approvals, team } = details.data
  const editableAssets = ['draft', 'planned', 'in_production'].includes(item.status)
  return <div className="stack">
    <Panel title={item.title}>
      <div className="section-row"><StatusBadge status={item.status} /><p className="muted">Revision {item.revision} · {formatLocal(item.scheduled_at, client.timezone)}</p></div>
      <ActionForm key={item.revision} label="Save content changes" reset={false} onSave={async values => {
        data(await db.from('content_items').update(contentValues(values, client.timezone))
          .eq('id', id).eq('client_id', client.id).eq('revision', item.revision).eq('status', item.status).select('id').single())
      }}><ContentFields item={item} timezone={client.timezone} /></ActionForm>
    </Panel>
    <Panel title="Internal review">
      {item.status === 'revision_required' && <p>Edit the content to start a fresh revision.</p>}
      {item.status === 'approved' && <p>This revision is approved and appears on the calendar. Editing it starts a fresh review cycle.</p>}
      {nextActions[item.status]?.map(action => <ActionForm key={action.status} label={action.label}
        onSave={values => transition(db, item, action.status, value(values, 'note').trim())}>
        {item.status === 'internal_review' && <label>{action.status === 'revision_required' ? 'Revision note' : 'Approval note (optional)'}
          <textarea name="note" required={action.status === 'revision_required'} maxLength={1000} rows={2} /></label>}
      </ActionForm>)}
      {approvals.length > 0 && <ul className="rows">{approvals.map(record => <li key={record.revision}>
        <div><strong>Revision {record.revision} · {statusNames[record.decision]}</strong>
        {record.note && <p>{record.note}</p>}</div><small>{formatLocal(record.created_at, client.timezone)}</small>
      </li>)}</ul>}
    </Panel>
    <div className="columns">
      <Panel title="Private assets">
        {editableAssets && <ActionForm label="Upload asset" onSave={values => {
          const file = values.get('file')
          if (!(file instanceof File)) throw new Error('Select a media file.')
          return attachAsset(db, item, file)
        }}><label>Media file<input name="file" type="file" required accept={assetTypes.join(',')} /></label>
        <small className="muted">PNG, JPEG or WebP up to 20 MiB. MP4 up to 50 MiB.</small></ActionForm>}
        {!editableAssets && <p className="muted">Asset changes are locked during review and after approval.</p>}
        {assets.length === 0 && <Empty>No assets attached.</Empty>}
        <ul className="rows">{assets.map(asset => <li key={asset.id}><div><strong>{asset.original_name}</strong>
          <small>Revision {asset.attached_revision} · {asset.ready_at ? 'Private' : 'Upload pending'}</small></div>
          {asset.ready_at ? <Download db={db} asset={asset} /> : editableAssets && asset.attached_revision === item.revision &&
            <ActionForm label="Finish upload" onSave={async () => done(await db.rpc('finish_asset', { asset: asset.id }))} />}
        </li>)}</ul>
      </Panel>
      <Panel title="Tasks">
        {team.length ? <ActionForm label="Assign task" onSave={async values => {
          const task = taskSchema.parse({ title: value(values, 'title'), assignee: value(values, 'assignee') })
          done(await db.from('tasks').insert({ ...scope, content_id: id, assignee_id: task.assignee, title: task.title }))
        }}><label>Task title<input name="title" maxLength={160} required /></label>
          <label>Assignee<select name="assignee" required defaultValue=""><option value="" disabled>Choose a team member</option>
          {team.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}</select></label>
        </ActionForm> : <Empty>Add a directory member in Settings to assign a task.</Empty>}
        {!tasks.length && <Empty>No tasks assigned.</Empty>}
        <ul className="rows">{tasks.map(task => <li key={task.id}><strong>{task.title}</strong>
          <span>{team.find(member => member.id === task.assignee_id)?.name ?? task.assignee_id}</span></li>)}</ul>
      </Panel>
    </div>
  </div>
}
