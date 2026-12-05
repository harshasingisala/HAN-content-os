import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { ActionForm, Empty, Notice, Panel, value } from '../components/forms'
import { data, done, type Db } from '../lib/api'
import type { Asset, Client, Content, Publication, PublicationDeliveryHistory, PublicationVariant, SocialAccount } from '../lib/database'
import { clientTimeInput, formatLocal, nameSchema, utcFromClientTime } from '../lib/domain'
import { Download } from './ContentDetail'

const platform = z.enum(['instagram', 'facebook', 'linkedin', 'youtube'])
const destinations = {
  instagram: { label: 'Instagram', url: 'https://www.instagram.com/' },
  facebook: { label: 'Facebook Pages', url: 'https://www.facebook.com/' },
  linkedin: { label: 'LinkedIn', url: 'https://www.linkedin.com/' },
  youtube: { label: 'YouTube Studio', url: 'https://studio.youtube.com/' },
}
const postUrl = z.url({ protocol: /^https$/ })
const publicationStatus: Record<Publication['status'], string> = {
  scheduled: 'Scheduled', cancelled: 'Cancelled', manually_confirmed: 'Manually confirmed',
  queued: 'Queued for provider', provider_confirmed: 'Provider confirmed', provider_failed: 'Provider failed',
  reconcile_required: 'Needs provider reconciliation',
}

export function Publishing({ db, client, actorId }: { db: Db; client: Client; actorId: string }) {
  const [contentChoice, setContent] = useState('')
  const [selectedAssets, setAssets] = useState<string[]>([])
  const scope = { organization_id: client.organization_id, client_id: client.id }
  const args = { org: client.organization_id, client: client.id }
  const index = useQuery({
    queryKey: ['publishing', actorId, client.id],
    queryFn: async () => {
      const [accounts, content, publications] = await Promise.all([
        db.from('social_accounts').select('*').match(scope).order('name').limit(200),
        db.from('content_items').select('*').match(scope).order('updated_at', { ascending: false }).limit(100),
        db.from('publications').select('*').match(scope).order('scheduled_at').limit(200),
      ])
      return { accounts: data(accounts), content: data(content), publications: data(publications) }
    },
  })
  const deliveryHistory=useQuery({queryKey:['publication-delivery-history',actorId,client.id],queryFn:async()=>
    data(await db.rpc('publication_delivery_history',args)) as PublicationDeliveryHistory[]})
  const item = index.data?.content.find(row => row.id === contentChoice) ?? index.data?.content[0]
  const details = useQuery({
    queryKey: ['publishing-content', actorId, client.id, item?.id], enabled: Boolean(item),
    queryFn: async () => {
      if (!item) throw new Error('Select content')
      const [variants, assets] = await Promise.all([
        db.from('publication_variants').select('*').match(scope).eq('content_id', item.id).order('version', { ascending: false }).limit(100),
        db.from('asset_versions').select('*').match(scope).eq('content_id', item.id).not('ready_at', 'is', null).order('original_name'),
      ])
      const rows = data(variants)
      const ids = rows.map(row => row.id)
      if (!ids.length) return { variants: rows, assets: data(assets), approved: [], attached: [] }
      const [approvals, attached] = await Promise.all([
        db.from('publication_approvals').select('variant_id').match(scope).in('variant_id', ids),
        db.from('publication_variant_assets').select('*').match(scope).in('variant_id', ids).order('position'),
      ])
      return { variants: rows, assets: data(assets), approved: data(approvals).map(row => row.variant_id), attached: data(attached) }
    },
  })
  const accounts = index.data?.accounts ?? []
  const latest = new Map<string, string>()
  for (const variant of details.data?.variants ?? []) {
    if (!latest.has(variant.account_id)) latest.set(variant.account_id, variant.id)
  }
  const assets = details.data?.assets.filter(asset => asset.attached_revision === item?.revision) ?? []
  const deliveryGroups=new Map<string,PublicationDeliveryHistory[]>()
  for(const row of deliveryHistory.data??[]){const rows=deliveryGroups.get(row.publication_id)??[];rows.push(row);deliveryGroups.set(row.publication_id,rows)}
  return <div className="stack">
    <Notice error={index.error ?? details.error ?? deliveryHistory.error} />
    {index.isPending && <p role="status">Loading publications…</p>}
    <Panel title="Social accounts">
      <ul className="rows">{accounts.map(account => <li key={account.id}><strong>{account.name}</strong>
        <span>{destinations[account.platform].label}</span>
        <small>{account.connection_id ? 'API account' : 'Manual account'}</small></li>)}</ul>
      <ActionForm label="Add manual account" onSave={async form => done(await db.from('social_accounts').insert({
        ...scope, name: nameSchema.parse(value(form, 'name')), platform: platform.parse(value(form, 'platform')),
      }))}>
        <label>Platform<select name="platform">{platform.options.map(entry =>
          <option key={entry} value={entry}>{destinations[entry].label}</option>)}</select></label>
        <label>Account name<input name="name" required maxLength={120} /></label>
      </ActionForm>
    </Panel>
    <Panel title="Platform variants">
      {index.data && !item && <Empty>Create content before preparing a publication.</Empty>}
      {item && <label>Content item<select value={item.id} onChange={event => { setContent(event.target.value); setAssets([]) }}>
        {index.data?.content.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
      </select></label>}
      {item && accounts.length > 0 && <ActionForm key={item.id} label="Save new variant version" onSave={async form => {
        const account = value(form, 'account')
        done(await db.rpc('create_publication_variant', { ...args, content: item.id, revision: item.revision,
          social_account: account, previous: latest.get(account) ?? null, caption: value(form, 'caption'),
          headline: value(form, 'headline'), description: value(form, 'description'),
          hashtags: value(form, 'hashtags'), call_to_action: value(form, 'cta'), assets: selectedAssets }))
        setAssets([])
      }}>
        <label>Destination<select name="account" required>{accounts.map(account =>
          <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
        <label>Caption<textarea name="caption" maxLength={5000} /></label>
        <label>Headline<input name="headline" maxLength={255} /></label>
        <label>Description<textarea name="description" maxLength={8000} /></label>
        <label>Hashtags<input name="hashtags" maxLength={1000} /></label>
        <label>Call to action<input name="cta" maxLength={500} /></label>
        {assets.map(asset => <label key={asset.id}><input type="checkbox" checked={selectedAssets.includes(asset.id)} onChange={event => {
          const checked = event.target.checked
          setAssets(current => checked ? [...current, asset.id] : current.filter(id => id !== asset.id))
        }} />{asset.original_name}{selectedAssets.includes(asset.id) && ' · position ' + (selectedAssets.indexOf(asset.id) + 1)}</label>)}
      </ActionForm>}
      {item && details.data?.variants.map(variant => {
        const account = accounts.find(row => row.id === variant.account_id)
        if (!account) return null
        const pending = index.data?.publications.find(row => row.variant_id === variant.id)
        const attached = details.data.attached.filter(row => row.variant_id === variant.id)
          .flatMap(row => details.data.assets.filter(asset => asset.id === row.asset_id))
        return <Variant key={variant.id} db={db} client={client} item={item} account={account} variant={variant}
          publication={pending} attached={attached} evidenceAssets={assets}
          approved={details.data.approved.includes(variant.id)} latest={latest.get(account.id) === variant.id} />
      })}
    </Panel>
    <Panel title="Publishing calendar">
      {index.data?.publications.length === 0 && <Empty>No publications scheduled.</Empty>}
      <ul className="rows">{index.data?.publications.map(publication => <li key={publication.id}>
        <time dateTime={publication.scheduled_at}>{formatLocal(publication.scheduled_at, client.timezone)}</time>
        <span>{accounts.find(account => account.id === publication.account_id)?.name}</span>
        <span>{publicationStatus[publication.status]}</span>
      </li>)}</ul>
    </Panel>
    <Panel title="Automatic delivery attempts">
      <p>These records show persisted worker jobs. A provider-rejected post may retry automatically; uncertain publication outcomes require reconciliation and are never blindly resent.</p>
      {deliveryHistory.isPending&&<p role="status">Loading delivery job history…</p>}
      {!deliveryHistory.isPending&&!deliveryHistory.isError&&!deliveryGroups.size&&<Empty>No automatic publishing jobs have been created.</Empty>}
      {[...deliveryGroups.entries()].map(([publicationId,rows])=>{const current=rows[0];return <section className="stack" key={publicationId}>
        <h3>{current.account_name} · {destinations[current.platform].label}</h3>
        <p>Publication {publicationStatus[current.publication_status as Publication['status']]??current.publication_status.replaceAll('_',' ')} ·
          job {current.job_status??'unavailable'} · {current.attempt_count??0}/{current.max_attempts??0} attempts · scheduled {formatLocal(current.scheduled_at,client.timezone)}</p>
        {current.job_status==='retry'&&current.next_attempt_at&&<p role="status">Automatic retry due {formatLocal(current.next_attempt_at,client.timezone)}.</p>}
        {current.job_status==='dead'&&<p role="alert">Automatic retries are exhausted. Review the attempt reason before taking action.</p>}
        {current.publication_status==='reconcile_required'&&<p role="alert">The provider outcome is uncertain. Reconcile the provider post before retrying to avoid a duplicate.</p>}
        {rows.some(row=>row.attempt_number!==null)&&<ol className="rows">{rows.filter(row=>row.attempt_number!==null).map(row=><li key={`${publicationId}:${row.attempt_number}`}>
          <strong>Attempt {row.attempt_number} · {row.attempt_outcome??'running'}</strong>
          <small>{row.result_code??'No result recorded'} · started {row.attempt_started_at?formatLocal(row.attempt_started_at,client.timezone):'time unavailable'}
            {row.attempt_finished_at?` · finished ${formatLocal(row.attempt_finished_at,client.timezone)}`:''}</small>
        </li>)}</ol>}
      </section>})}
      {deliveryHistory.data?.length===200&&<p role="status">Showing the 200 most recently scheduled automatic publications.</p>}
    </Panel>
  </div>
}

function Variant({ db, client, item, account, variant, publication, attached, evidenceAssets, approved, latest }:
  { db: Db; client: Client; item: Content; account: SocialAccount; variant: PublicationVariant;
    publication?: Publication; attached: Asset[]; evidenceAssets: Asset[]; approved: boolean; latest: boolean }) {
  const current = latest && variant.content_revision === item.revision && item.status === 'approved'
  const confirmed = publication?.status === 'manually_confirmed' || publication?.status === 'provider_confirmed'
  const automatic = publication?.mode === 'automatic'
  const canAutomaticallyPublish = account.connection_id && (account.platform === 'facebook' || account.platform === 'linkedin')
    && !attached.length && Boolean(variant.caption.trim())
  const args = { org: client.organization_id, client: client.id, variant: variant.id }
  return <section className="stack">
    <h3>{account.name} · variant {variant.version}</h3>
    <p>Content revision {variant.content_revision} · {publication ? publicationStatus[publication.status] :
      !latest || variant.content_revision !== item.revision ? 'Stale variant' :
      item.status !== 'approved' ? 'Waiting for content approval' : approved ? 'Variant approved' : 'Waiting for variant approval'}</p>
    {variant.headline && <strong>{variant.headline}</strong>}
    <p>{variant.caption}</p>
    {variant.description && <p>{variant.description}</p>}
    {variant.hashtags && <p>{variant.hashtags}</p>}
    {variant.call_to_action && <p>{variant.call_to_action}</p>}
    {attached.length > 0 && <ol className="rows">{attached.map(asset => <li key={asset.id}>
      <span>{asset.original_name}</span><Download db={db} asset={asset} />
    </li>)}</ol>}
    {current && !approved && <ActionForm label="Approve variant" onSave={async () =>
      done(await db.rpc('change_manual_publication', { ...args, action: 'approve' }))} />}
    {current && approved && !publication && canAutomaticallyPublish && <ActionForm label="Queue automatic text publication"
      onSave={async form => done(await db.rpc('automatic_publication', { ...args, action: 'schedule',
        scheduled: utcFromClientTime(value(form, 'time'), client.timezone) }))}>
      <label>Automatic schedule in {client.timezone}<input name="time" type="datetime-local" required
        defaultValue={clientTimeInput(item.scheduled_at, client.timezone)} /></label>
    </ActionForm>}
    {automatic && publication.status === 'queued' && <ActionForm label="Cancel automatic publication" onSave={async () =>
      done(await db.rpc('automatic_publication', { ...args, action: 'cancel' }))} />}
    {current && approved && !confirmed && !automatic && <>
      <ActionForm label={publication?.status === 'scheduled' ? 'Update schedule' : 'Schedule manual publication'} onSave={async form =>
        done(await db.rpc('change_manual_publication', { ...args, action: 'schedule',
          scheduled: utcFromClientTime(value(form, 'time'), client.timezone) }))}>
        <label>Schedule in {client.timezone}<input name="time" type="datetime-local" required
          defaultValue={clientTimeInput(publication?.scheduled_at ?? item.scheduled_at, client.timezone)} /></label>
      </ActionForm>
      {publication?.status === 'scheduled' && <>
        <a href={destinations[account.platform].url} target="_blank" rel="noreferrer">Open {destinations[account.platform].label}</a>
        {variant.caption && <ActionForm label="Copy caption" success="Caption copied." onSave={() => navigator.clipboard.writeText(variant.caption)} />}
        <ActionForm label="Confirm manual publication" onSave={async form => {
          const actual = value(form, 'actual')
          const link = value(form, 'link').trim()
          done(await db.rpc('change_manual_publication', { ...args, action: 'confirm',
            published: actual ? utcFromClientTime(actual, client.timezone) : new Date().toISOString(),
            public_link: link ? postUrl.parse(link) : undefined, provider_ref: value(form, 'external'),
            evidence: value(form, 'evidence'), attached_evidence: value(form, 'attachment') || undefined }))
        }}>
          <label>Actual publishing time in {client.timezone}<input type="datetime-local" name="actual" step="1" />
            <small>Leave blank to record the current time.</small></label>
          <label>Post URL<input type="url" name="link" /></label>
          <label>External post ID<input name="external" maxLength={255} /></label>
          <label>Evidence or reason a post reference is unavailable<textarea name="evidence" maxLength={2000} /></label>
          <label>Private evidence asset<select name="attachment"><option value="">None</option>
            {evidenceAssets.map(asset => <option key={asset.id} value={asset.id}>{asset.original_name}</option>)}</select></label>
        </ActionForm>
      </>}
    </>}
    {!confirmed && publication?.status === 'scheduled' && <ActionForm label="Cancel publication" onSave={async () =>
      done(await db.rpc('change_manual_publication', { ...args, action: 'cancel' }))} />}
    {confirmed && publication.published_at && <p>Published {formatLocal(publication.published_at, client.timezone)}</p>}
  </section>
}
