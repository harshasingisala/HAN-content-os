import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { z } from 'zod'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import { data, type Db } from '../lib/api'
import type { Client } from '../lib/database'
import type { WebhookSubscription } from '../lib/database'

const listingSchema = z.object({
  connections: z.array(z.object({
    id: z.uuid(), label: z.string(), provider: z.string(), status: z.string(), health: z.string(),
  })),
  providers: z.array(z.object({ provider: z.string() })),
  driveAuthorizationConfigured: z.boolean(),
})
const labels: Record<string, string> = {
  drive: 'Google Drive', instagram: 'Instagram', facebook: 'Facebook Pages', linkedin: 'LinkedIn',
  youtube: 'YouTube', openai: 'OpenAI', gemini: 'Gemini', anthropic: 'Anthropic', n8n: 'n8n',
  awaiting_authorization: 'Awaiting authorization', authorized: 'Authorized', disconnected: 'Disconnected',
  reconnect_required: 'Reconnection required', unverified: 'Unverified', healthy: 'Healthy',
  degraded: 'Degraded', unavailable: 'Unavailable',
}
const drivePage = z.object({ files: z.array(z.object({ id: z.string(), name: z.string(), mimeType: z.string() })),
  nextPageToken: z.string().optional() })

const eventChoices=['content.created','content.revised','asset.attached','crm.lead_created','crm.lead_stage_changed','crm.activity_recorded',
  'crm.follow_up_completed','finance.transaction_recorded','finance.cost_recorded','finance.imported','finance.import_reconciled',
  'finance.attribution_calculated','ai.generation_created','ai.generation_reviewed','report.snapshot_created','publication.confirm','job.dead']

function N8nSetup({connectionId,client,db,request,refresh}:{connectionId:string;client:Client;db:Db;
  request:(path:string,method?:string,body?:object)=>Promise<unknown>;refresh:()=>Promise<unknown>}){
  const scope={org:client.organization_id,client:client.id},subscription=useQuery({queryKey:['n8n-subscription',client.id,connectionId],queryFn:async()=>{
    const result=await db.from('webhook_subscriptions').select('*').eq('organization_id',scope.org).eq('client_id',client.id)
      .eq('connection_id',connectionId).maybeSingle();if(result.error)throw result.error
    return result.data as WebhookSubscription|null
  }})
  return <Panel title="n8n event delivery"><p>Delivery remains off until the signed challenge succeeds. The trusted worker signs every event and retries with a stable idempotency key.</p>
    <ActionForm label="Save n8n endpoint" reset={false} success="Endpoint saved; awaiting signed challenge verification." onSave={async form=>{
      const events=form.getAll('events').map(String)
      if(!events.length)throw new Error('Select at least one event type.')
      const target=value(form,'target_url').trim(),url=new URL(target)
      if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw new Error('Use an HTTPS webhook URL without credentials, query or fragment.')
      const result=await db.rpc('configure_n8n_webhook',{...scope,connection:connectionId,target,events});if(result.error)throw result.error
      await subscription.refetch()
    }}><label>Webhook URL<input type="url" name="target_url" defaultValue={subscription.data?.target_url??''} required maxLength={2048}/></label>
      <fieldset><legend>Events</legend><div className="event-options">{eventChoices.map(event=><label key={event}><input type="checkbox" name="events" value={event}
        defaultChecked={subscription.data?.event_types.includes(event)??['crm.lead_created','publication.confirm'].includes(event)}/>{event}</label>)}</div></fieldset>
    </ActionForm><Notice error={subscription.error}/>
    {subscription.data&&<><p>Delivery state: <strong>{subscription.data.status==='active'?'Authorized and active':'Awaiting signed verification'}</strong></p>
      {subscription.data.status!=='active'&&<ActionForm label="Verify signed endpoint and activate" success="Signed challenge verified; event delivery is active." onSave={async()=>{
        await request('/'+connectionId+'/verify-n8n','POST',{organizationId:scope.org,clientId:scope.client})
        await subscription.refetch();await refresh()
      }}/>}</>}
  </Panel>
}

function DriveFiles({ connectionId, actorId, db, client, load, importFile }: { connectionId: string; actorId: string;
  db: Db; client: Client; load: (folderId?: string, pageToken?: string) => Promise<unknown>;
  importFile: (fileId: string, contentId: string, revision: number) => Promise<unknown> }) {
  const [parents, setParents] = useState<Array<{ id: string; name: string }>>([])
  const [pageToken, setPageToken] = useState<string>()
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<{ id: string; name: string }>()
  const folder = parents.at(-1)
  const files = useQuery({
    queryKey: ['drive-authorized-files', actorId, connectionId, folder?.id, pageToken],
    enabled: open,
    queryFn: async () => drivePage.parse(await load(folder?.id, pageToken)),
  })
  const editable = useQuery({
    queryKey: ['drive-target-content', actorId, client.id],
    enabled: Boolean(selection),
    queryFn: async () => data(await db.from('content_items').select('id,title,revision').eq('client_id', client.id)
      .eq('organization_id', client.organization_id).in('status', ['draft', 'planned', 'in_production'])
      .order('updated_at', { ascending: false }).limit(100)),
  })
  return <div className="stack">
    <button type="button" onClick={() => setOpen(value => !value)} aria-expanded={open}>
      {open ? 'Hide Drive files' : 'Browse authorized Drive files'}
    </button>
    {open && <>
      {folder && <button type="button" onClick={() => { setParents(parents.slice(0, -1)); setPageToken(undefined) }}>
        Back from {folder.name}
      </button>}
      <Notice error={files.error} />
      {files.isPending && <p role="status">Loading Drive files…</p>}
      {files.data?.files.length === 0 && <Empty>No authorized files are visible in this folder.</Empty>}
      <ul className="rows">{files.data?.files.map(file => <li key={file.id}>
        {file.mimeType === 'application/vnd.google-apps.folder'
          ? <button type="button" onClick={() => { setParents([...parents, file]); setPageToken(undefined) }}>{file.name}</button>
          : <><span>{file.name}</span>{['image/png', 'image/jpeg', 'image/webp'].includes(file.mimeType) &&
            <button type="button" onClick={() => setSelection(file)} aria-label={'Select ' + file.name + ' for import'}>Select for import</button>}</>}
      </li>)}</ul>
      {files.data?.nextPageToken && <button type="button" onClick={() => setPageToken(files.data?.nextPageToken)}>Next files</button>}
      {selection && <div>
        <Notice error={editable.error} />
        {editable.data?.length === 0 && <Empty>Create or open editable content before importing a Drive image.</Empty>}
        {!!editable.data?.length && <ActionForm label="Import image" success="Drive image imported." onSave={async form => {
          const item = editable.data?.find(row => row.id === value(form, 'content'))
          if (!item) throw new Error('Select an editable content revision.')
          await importFile(selection.id, item.id, item.revision)
        }}>
          <p>{selection.name}</p>
          <label>Attach to content<select name="content" required>{editable.data.map(item =>
            <option key={item.id} value={item.id}>{item.title} · revision {item.revision}</option>)}</select></label>
        </ActionForm>}
      </div>}
    </>}
  </div>
}

export function Integrations({ client, session, db }: { client: Client; session: Session; db: Db }) {
  const scope = { organizationId: client.organization_id, clientId: client.id }
  const query = '?' + new URLSearchParams(scope)
  const request = async (path: string, method = 'GET', body?: object) => {
    const response = await fetch('/api/integrations' + path, {
      method, headers: { authorization: 'Bearer ' + session.access_token,
        ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!response.ok) {
      const failure = await response.json().catch(() => null)
      throw new Error(failure?.error ?? 'Integrations are currently unavailable.')
    }
    return response.json()
  }
  const information = useQuery({
    queryKey: ['integrations', client.organization_id, client.id, session.user.id],
    queryFn: async () => listingSchema.parse(await request(query)),
  })
  const providers = information.data?.providers ?? []
  return <div className="stack">
    <Panel title="Connections">
      <Notice error={information.error} />
      {information.isPending && <p role="status">Loading connections…</p>}
      {information.data?.connections.length === 0 && <Empty>No connections have been set up for this workspace.</Empty>}
      <ul className="rows">{information.data?.connections.map(connection => <li key={connection.id}>
        <div><strong>{connection.label}</strong><small>{labels[connection.provider] ?? connection.provider}</small></div>
        <div><span className="badge">{labels[connection.status] ?? connection.status}</span>
          <small>{labels[connection.health] ?? connection.health}</small></div>
        {connection.provider === 'drive' && information.data?.driveAuthorizationConfigured &&
          ['awaiting_authorization', 'reconnect_required'].includes(connection.status) &&
          <ActionForm label="Authorize Google Drive" onSave={async () => {
            const { url } = z.object({ url: z.url() }).parse(await request('/' + connection.id + '/authorize-drive', 'POST', scope))
            if (new URL(url).origin !== 'https://accounts.google.com') throw new Error('Unexpected authorization provider')
            location.assign(url)
          }} />}
        {connection.provider === 'drive' && connection.status === 'authorized' && <DriveFiles connectionId={connection.id}
          actorId={session.user.id} db={db} client={client} importFile={(fileId, contentId, revision) =>
            request('/' + connection.id + '/import-drive', 'POST', { ...scope, fileId, contentId, revision })} load={(folderId, pageToken) => {
          const parameters = new URLSearchParams(scope)
          if (folderId) parameters.set('folderId', folderId)
          if (pageToken) parameters.set('pageToken', pageToken)
          return request('/' + connection.id + '/drive-files?' + parameters)
        }} />}
        {connection.provider==='n8n'&&connection.status!=='disconnected'&&<N8nSetup connectionId={connection.id} client={client} db={db} request={request}
          refresh={()=>information.refetch()} />}
        {connection.status !== 'disconnected' && <ActionForm label="Disconnect" success="Connection disconnected."
          onSave={async () => { await request('/' + connection.id + query, 'DELETE'); await information.refetch() }} />}
      </li>)}</ul>
    </Panel>
    {providers.length > 0 && <Panel title="Add a connection">
      <ActionForm label="Add connection" success="Connection added. Authorization is pending." onSave={async form => {
        await request('', 'POST', { ...scope, connectionId: crypto.randomUUID(),
          provider: value(form, 'provider'), label: value(form, 'label') })
        await information.refetch()
      }}>
        <label>Provider<select name="provider">{providers.map(({ provider }) =>
          <option key={provider} value={provider}>{labels[provider] ?? provider}</option>)}</select></label>
        <label>Connection name<input name="label" required maxLength={120} /></label>
      </ActionForm>
    </Panel>}
  </div>
}
