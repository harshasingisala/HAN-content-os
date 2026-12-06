import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { ActionForm, Empty, Notice, Panel, value } from './components/forms'
import { ContentDetail } from './features/ContentDetail'
import { ActivityHistory, AssetLibrary, Campaigns, ClientForm, CommandCenter, ContentList, Directory, NewContent } from './features/Workspace'
import { data, done, listClients } from './lib/api'
import type { Db } from './lib/api'
import { errorMessage } from './lib/domain'
import { supabase } from './lib/supabase'

const Calendar = lazy(() => import('./features/Calendar').then(module => ({ default: module.Calendar })))
const Integrations = lazy(() => import('./features/Integrations').then(module => ({ default: module.Integrations })))
const Analytics = lazy(() => import('./features/Analytics').then(module => ({ default: module.Analytics })))
const Publishing = lazy(() => import('./features/Publishing').then(module => ({ default: module.Publishing })))
const CRM = lazy(() => import('./features/CRM').then(module => ({ default: module.CRM })))
const Finance = lazy(() => import('./features/Finance').then(module => ({ default: module.Finance })))
const AIStudio = lazy(() => import('./features/AIStudio').then(module => ({ default: module.AIStudio })))
const Reports = lazy(() => import('./features/Reports').then(module => ({ default: module.Reports })))

type Page = 'Command Center' | 'Workspaces' | 'Content' | 'Calendar' | 'Assets' | 'Approvals' | 'Publishing' | 'Analytics' | 'CRM' | 'Finance' | 'AI Studio' | 'Reports' | 'Integrations' | 'Activity' | 'Settings'
const nav: { page: Page; mark: string }[] = [
  { page: 'Command Center', mark: '⌂' }, { page: 'Workspaces', mark: '▤' }, { page: 'Content', mark: '▣' },
  { page: 'Calendar', mark: '▦' }, { page: 'Assets', mark: '▧' }, { page: 'Approvals', mark: '✓' },
  { page: 'Publishing', mark: '↗' }, { page: 'Analytics', mark: '◴' }, { page: 'CRM', mark: '◎' }, { page: 'Finance', mark: '¤' }, { page: 'AI Studio', mark: '✳' }, { page: 'Reports', mark: '▤' }, { page: 'Integrations', mark: '↔' }, { page: 'Activity', mark: '≡' }, { page: 'Settings', mark: '⚙' },
]

function Brand() {
  return <div className="brand"><div><strong>HAN</strong><small>MEDIA FACTORY</small></div></div>
}

function SignIn({ db }: { db: Db }) {
  return <main className="auth-shell"><section className="auth-card"><Brand /><h1>Sign in</h1><p>Use your assigned administrator account.</p>
    <ActionForm label="Sign in" reset={false} onSave={async form => done(await db.auth.signInWithPassword({
      email: value(form, 'email').trim(), password: value(form, 'password'),
    }))}><label>Email address<input name="email" type="email" required autoComplete="username" /></label>
      <label>Password<input name="password" type="password" required autoComplete="current-password" /></label>
    </ActionForm>
  </section></main>
}

function VerifyFactor({ db, complete }: { db: Db; complete: () => Promise<unknown> }) {
  return <main className="auth-shell"><section className="auth-card"><Brand /><h1>Verify your account</h1>
    <ActionForm label="Verify code" onSave={async form => {
      const factors = data(await db.auth.mfa.listFactors())
      const factor = factors.totp[0]
      if (!factor) throw new Error('A verified authenticator is required.')
      done(await db.auth.mfa.challengeAndVerify({ factorId: factor.id, code: value(form, 'code').trim() }))
      await complete()
    }}><label>Authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required /></label></ActionForm>
    <SignOut db={db} /></section></main>
}

function SignOut({ db }: { db: Db }) {
  const [error, setError] = useState<unknown>(null)
  return <><button type="button" onClick={async () => {
    try { done(await db.auth.signOut({ scope: 'local' })) } catch (failure) { setError(failure) }
  }}>Sign out</button><Notice error={error} /></>
}

function WorkspaceApp({ db, session }: { db: Db; session: Session }) {
  const [page, setPage] = useState<Page>(() => new URLSearchParams(location.search).get('view') === 'integrations'
    ? 'Integrations' : 'Command Center')
  const [orgChoice, setOrg] = useState('')
  const [clientChoice, setClient] = useState('')
  const [item, setItem] = useState<string | null>(null)
  const [moreOpen,setMoreOpen]=useState(false)
  const moreDialog = useRef<HTMLDialogElement>(null)
  const [theme,setTheme]=useState<'light'|'dark'>(()=>{
    try{return localStorage.getItem('han-theme')==='dark'?'dark':'light'}catch{return 'light'}
  })
  useEffect(()=>{
    document.documentElement.dataset.theme=theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content',theme==='dark'?'#080808':'#ffffff')
    try{localStorage.setItem('han-theme',theme)}catch{/* Theme still applies for this session. */}
  },[theme])

  const access = useQuery({ queryKey: ['access', session.user.id], queryFn: async () => {
    const [memberships, organizations] = await Promise.all([
      db.from('admin_memberships').select('*').eq('user_id', session.user.id).eq('active',true).order('organization_id'),
      db.from('organizations').select('*').order('name'),
    ])
    return { memberships: data(memberships), organizations: data(organizations) }
  } })
  const membership = access.data?.memberships.find(row => row.organization_id === orgChoice) ?? access.data?.memberships[0]
  const org = membership?.organization_id ?? ''
  const owner = membership?.role === 'owner'
  const clients = useQuery({ queryKey: ['clients', org], queryFn: () => listClients(db, org), enabled: Boolean(org) })
  const client = clients.data?.find(workspace => workspace.id === clientChoice) ?? clients.data?.[0]

  function navigate(next: Page) {
    setPage(next)
    setItem(null)
  }
  const open = (id: string) => { setItem(id); setPage('Content') }
  const goToItem = (row: { id: string }) => open(row.id)

  if (access.isPending) return <main className="auth-shell"><p role="status">Checking administrator access…</p></main>
  if (access.isError || !membership) return <main className="auth-shell"><section className="auth-card"><Brand />
    <h1>{access.isError ? 'Could not verify access' : 'Administrator access required'}</h1><Notice error={access.error} />
    {!access.isError && <p>Your account has no active administrator membership.</p>}<SignOut db={db} />
  </section></main>
  return <div className="shell">
    <a className="skip" href="#main-content">Skip to content</a>
    <aside className="sidebar"><Brand /><nav aria-label="Main">
      {nav.map(entry => <button aria-current={page === entry.page ? 'page' : undefined} key={entry.page} onClick={() => navigate(entry.page)}>
        <span aria-hidden="true">{entry.mark}</span>{entry.page}
      </button>)}
    </nav><div className="sidebar-footer"><span>{session.user.email}</span><SignOut db={db} /></div></aside>
    <main id="main-content" className="main" tabIndex={-1}>
      <header className="topbar">
        <div className="topbar-heading"><Brand/><div><p className="eyebrow">{access.data?.organizations.find(row => row.id === org)?.name ?? 'HAN Media Factory'}</p><h1>{page}</h1></div></div>
        <div className="context">
          {(access.data?.organizations.length ?? 0) > 1 && <label>Organization<select value={org} onChange={event => {
            setOrg(event.target.value); setClient(''); setItem(null)
          }}>{access.data?.organizations.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>}
          {!!clients.data?.length && <label>Active workspace<select value={client?.id ?? ''} onChange={event => {
            setClient(event.target.value); setItem(null)
          }}>{clients.data.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>}
          <button type="button" className="theme-toggle" aria-label={`Switch to ${theme==='light'?'dark':'light'} mode`} onClick={()=>setTheme(value=>value==='light'?'dark':'light')}>{theme==='light'?'☾':'☼'}</button>
        </div>
      </header>
      <Notice error={clients.error} />
      {clients.isPending && <p role="status">Loading workspaces…</p>}
      <Suspense fallback={<p role="status">Loading {page}…</p>}>
      {page === 'Workspaces' && <div className="columns">
        <Panel title="Client workspaces">{clients.data?.length === 0 && <Empty>No workspaces available.</Empty>}
          <ul className="rows">{clients.data?.map(row => <li key={row.id}><div><button className="text-button" onClick={() => {
            setClient(row.id); navigate('Command Center')
          }}>{row.name}</button><small>{row.timezone}</small></div>{row.id === client?.id && <span className="badge">Active</span>}</li>)}</ul>
        </Panel>
        {owner && <Panel title="New workspace"><ClientForm db={db} org={org} onCreated={setClient} /></Panel>}
      </div>}
      {page === 'Settings' && <div className="columns">
        <Directory db={db} org={org} owner={owner} />
        {client && owner && <Panel title="Workspace settings"><ClientForm key={client.id} db={db} org={org} client={client} /></Panel>}
      </div>}
      {!client && !clients.isPending && !clients.isError && !['Workspaces', 'Settings'].includes(page) &&
        <Panel title="Choose a workspace"><Empty>{owner ? 'Create a client workspace to plan content.' : 'Ask an owner to grant access to a client workspace.'}</Empty>
          <button className="primary" onClick={() => navigate('Workspaces')}>Open workspaces</button></Panel>}
      {client && page === 'Command Center' && <CommandCenter key={client.id} db={db} client={client} onOpen={goToItem} onNavigate={navigate} />}
      {client && page === 'Content' && (item ? <div className="stack">
        <button className="back" onClick={() => setItem(null)}>← All content</button><ContentDetail key={item} db={db} client={client} id={item} />
      </div> : <div className="stack" key={client.id}><div className="columns"><Campaigns db={db} client={client} />
        <NewContent db={db} client={client} onOpen={goToItem} /></div><ContentList db={db} client={client} onOpen={goToItem} /></div>)}
      {client && page === 'Calendar' && <Calendar key={client.id} db={db} client={client} onOpen={goToItem}
        onCreate={()=>navigate('Content')} onNavigate={navigate} />}
      {client && page === 'Approvals' && <ContentList key={client.id} db={db} client={client} onOpen={goToItem} review />}
      {client && page === 'Assets' && <AssetLibrary key={client.id} db={db} client={client} />}
      {client && page === 'Publishing' && <Publishing key={client.id} db={db} client={client} actorId={session.user.id} />}
      {client && page === 'Analytics' && <Analytics key={client.id} db={db} client={client} />}
      {client && page === 'CRM' && <CRM key={client.id} db={db} client={client} />}
      {client && page === 'Finance' && <Finance key={client.id} db={db} client={client} />}
      {client && page === 'AI Studio' && <AIStudio key={client.id} db={db} client={client} />}
      {client && page === 'Reports' && <Reports key={client.id} db={db} client={client} />}
      {client && page === 'Integrations' && <Integrations key={client.id} db={db} client={client} session={session} />}
      {client && page === 'Activity' && <ActivityHistory key={client.id} db={db} client={client} />}
      </Suspense>
    </main>
    <nav className="mobile-bottom-nav" aria-label="Quick navigation">
      <button type="button" aria-current={page==='Command Center'?'page':undefined} onClick={()=>navigate('Command Center')}><span aria-hidden="true">⌂</span>Home</button>
      <button type="button" aria-current={page==='Calendar'?'page':undefined} onClick={()=>navigate('Calendar')}><span aria-hidden="true">▦</span>Calendar</button>
      <button type="button" aria-current={page==='Content'?'page':undefined} onClick={()=>navigate('Content')}><span aria-hidden="true">＋</span>Create</button>
      <button type="button" aria-current={page==='Analytics'?'page':undefined} onClick={()=>navigate('Analytics')}><span aria-hidden="true">▥</span>Analytics</button>
      <button type="button" aria-expanded={moreOpen} aria-controls="mobile-more" aria-haspopup="dialog" onClick={() => {
        moreDialog.current?.showModal()
        setMoreOpen(true)
      }}><span aria-hidden="true">⊞</span>More</button>
    </nav>
    <dialog ref={moreDialog} id="mobile-more" className="mobile-more-sheet" aria-labelledby="mobile-more-title" onClose={() => setMoreOpen(false)}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
      <section>
        <div className="section-row"><h2 id="mobile-more-title">More sections</h2><button type="button" onClick={() => moreDialog.current?.close()}>Close</button></div>
        <div className="mobile-more-grid">{nav.filter(entry => !['Command Center', 'Calendar', 'Content', 'Analytics'].includes(entry.page)).map(entry =>
          <button key={entry.page} type="button" aria-current={page === entry.page ? 'page' : undefined} onClick={() => {
            navigate(entry.page)
            moreDialog.current?.close()
          }}><span aria-hidden="true">{entry.mark}</span>{entry.page}</button>)}</div>
        <div className="mobile-account"><span>{session.user.email}</span><SignOut db={db} /></div>
      </section>
    </dialog>
  </div>
}

function SignedIn({ db, session }: { db: Db; session: Session }) {
  const [cache] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } }))
  return <QueryClientProvider client={cache}><AccessGate db={db} session={session} /></QueryClientProvider>
}

function AccessGate({ db, session }: { db: Db; session: Session }) {
  const assurance = useQuery({ queryKey: ['assurance', session.user.id], queryFn: async () => data(await db.auth.mfa.getAuthenticatorAssuranceLevel()) })
  if (assurance.isPending) return <main className="auth-shell"><p role="status">Verifying session…</p></main>
  if (assurance.isError) return <main className="auth-shell"><section className="auth-card"><Notice error={assurance.error} /><SignOut db={db} /></section></main>
  if (assurance.data.nextLevel === 'aal2' && assurance.data.currentLevel !== 'aal2') {
    return <VerifyFactor db={db} complete={() => assurance.refetch()} />
  }
  return <WorkspaceApp db={db} session={session} />
}

function SessionRoot({ db }: { db: Db }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [failure, setFailure] = useState('')
  const [cache] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  useEffect(() => {
    let active = true
    const { data: { subscription } } = db.auth.onAuthStateChange((_event, next) => { if (active) setSession(next) })
    void db.auth.getSession().then(result => { if (active && result.error) setFailure(errorMessage(result.error)) },
      error => { if (active) setFailure(errorMessage(error)) })
    return () => { active = false; subscription.unsubscribe() }
  }, [db])
  if (failure) return <main className="auth-shell"><p role="alert">{failure}</p></main>
  if (session === undefined) return <main className="auth-shell"><p role="status">Loading sign-in…</p></main>
  if (session === null) return <QueryClientProvider client={cache}><SignIn db={db} /></QueryClientProvider>
  return <SignedIn key={session.user.id} db={db} session={session} />
}

const publicRedirectRequests=new Map<string,Promise<string>>()
function PublicCampaignRedirect({db,slug}:{db:Db;slug:string}){
  const [failure,setFailure]=useState(false)
  useEffect(()=>{
    let active=true
    let request=publicRedirectRequests.get(slug)
    if(!request){request=(async()=>{const result=await db.rpc('record_campaign_link_visit',{p_slug:slug})
      if(result.error||typeof result.data!=='string')throw result.error??new Error('Tracking destination unavailable')
      const destination=new URL(result.data)
      if(destination.protocol!=='https:'||destination.username||destination.password||destination.hash)throw new Error('Tracking destination invalid')
      return destination.href
    })();publicRedirectRequests.set(slug,request);setTimeout(()=>publicRedirectRequests.delete(slug),2000)}
    void request.then(destination=>{if(active)location.replace(destination)},()=>{if(active)setFailure(true)})
    return()=>{active=false}
  },[db,slug])
  return <main className="auth-shell"><section className="auth-card"><Brand/><h1>{failure?'Link unavailable':'Opening campaign link'}</h1>
    {failure?<p>This campaign link is paused or unavailable. Ask the sender for an updated link.</p>:<p role="status">Redirecting to the campaign destination…</p>}</section></main>
}

export default function App() {
  const redirect=/^\/r\/([A-Za-z0-9_-]{18,32})\/?$/.exec(location.pathname)
  if(supabase&&redirect)return <PublicCampaignRedirect db={supabase} slug={redirect[1]!}/>
  return supabase ? <SessionRoot db={supabase} /> : <main className="auth-shell"><section className="auth-card">
    <Brand /><h1>Supabase setup required</h1><p>Configure the local URL, or the exact authorized project URL and reference, plus its publishable key in <code>.env.local</code>, then restart the app.</p>
  </section></main>
}
