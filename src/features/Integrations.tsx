import { useQuery } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { z } from 'zod'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import type { Client } from '../lib/database'

const listingSchema = z.object({
  connections: z.array(z.object({
    id: z.uuid(), label: z.string(), provider: z.string(), status: z.string(), health: z.string(),
  })),
  providers: z.array(z.object({ provider: z.string() })),
})
const labels: Record<string, string> = {
  drive: 'Google Drive', instagram: 'Instagram', facebook: 'Facebook Pages', linkedin: 'LinkedIn',
  youtube: 'YouTube', openai: 'OpenAI', gemini: 'Gemini', anthropic: 'Anthropic', n8n: 'n8n',
  awaiting_authorization: 'Awaiting authorization', authorized: 'Authorized', disconnected: 'Disconnected',
  reconnect_required: 'Reconnection required', unverified: 'Unverified', healthy: 'Healthy',
  degraded: 'Degraded', unavailable: 'Unavailable',
}

export function Integrations({ client, session }: { client: Client; session: Session }) {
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
