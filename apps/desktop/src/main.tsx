import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Caps, Command, Job, MeshState, Peer, Telemetry } from './types';
import './style.css';

type Page = 'Overview' | 'Peers' | 'Jobs' | 'Activity' | 'Settings';
const pages: { name: Page; icon: string }[] = [{ name: 'Overview', icon: '◫' }, { name: 'Peers', icon: '⌘' }, { name: 'Jobs', icon: '▤' }, { name: 'Activity', icon: '⌁' }, { name: 'Settings', icon: '⚙' }];
const number = (value: number) => value.toLocaleString();
const short = (key: string) => key.slice(0, 8) + '…' + key.slice(-6);
const memory = (mib?: number | null) => mib == null ? 'Unavailable' : `${(mib / 1024).toFixed(1)} GB`;
const time = (date: string) => new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function Badge({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: string }) { return <span className={`badge ${tone}`}><span className="status-dot" />{children}</span>; }
function Panel({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: React.ReactNode; children: React.ReactNode }) { return <section className="panel"><div className="panel-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</div>{children}</section>; }
function Empty({ title, text, action }: { title: string; text: string; action?: React.ReactNode }) { return <div className="empty"><div className="empty-mark">✳</div><h3>{title}</h3><p>{text}</p>{action}</div>; }
function Metric({ label, value, detail }: { label: string; value: React.ReactNode; detail: string }) { return <div className="metric"><span>{label}</span><strong>{value}</strong><small>{detail}</small></div>; }
function WorkerCard({ worker }: { worker: Telemetry | null }) {
  return <Panel title="This device" subtitle="Local worker and hardware inventory" action={<Badge tone={worker ? 'good' : 'bad'}>{worker ? 'Ready' : 'Unavailable'}</Badge>}>
    {worker ? <><div className="mini-grid"><div><span>Logical CPU cores</span><strong>{worker.cpuSlots}</strong></div><div><span>Available memory</span><strong>{memory(worker.availableRamMiB)}</strong></div><div><span>Python runtime</span><strong>{worker.python}</strong></div><div><span>GPU sharing</span><strong>Off</strong></div></div><div className="usage"><span>CPU utilization</span><b>{worker.cpuPercent == null ? 'Unavailable' : `${Math.round(worker.cpuPercent)}%`}</b><div className="bar"><div style={{ width: `${worker.cpuPercent || 0}%` }} /></div></div></> : <p className="muted">Install the local Python runtime and worker dependencies, then restart PeerMesh.</p>}
  </Panel>;
}
function NodeCard({ peer, command }: { peer: Peer; command: Command }) { return <div className="node-card"><div className="node-heading"><div className="device-icon">▣</div><div><h3>{peer.alias}</h3><p className="mono">{short(peer.fingerprint)}</p></div><Badge tone={peer.state === 'Available' ? 'good' : peer.state === 'Busy' ? 'accent' : 'neutral'}>{peer.state}</Badge></div><div className="node-details"><span>CPU slots <b>{peer.caps?.cpuSlots ?? '—'}</b></span><span>Memory cap <b>{peer.caps ? `${peer.caps.ramMiB} MiB` : '—'}</b></span><span>Route <b>{peer.route}</b></span></div><button className="button subtle" onClick={() => command('disconnect', peer.fingerprint)}>Disconnect</button></div>; }
function NearbyComputers({ state, command }: { state: MeshState; command: Command }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [connecting, setConnecting] = useState(false);
  const peers = [...state.nearby].sort((a, b) => a.alias.localeCompare(b.alias));

  return <Panel title="Nearby computers" subtitle={`${peers.length} PeerMesh ${peers.length === 1 ? 'computer' : 'computers'} sharing on your local network.`} action={<button className="button subtle" onClick={() => command('refreshDiscovery')}>Refresh</button>}>
    {peers.length === 0 ? <Empty title="Looking for nearby computers" text="Open PeerMesh on other computers connected to the same network and start sharing." /> : <div className="list">
      {peers.map(peer => {
        const connection = state.nodes.find(node => node.fingerprint === peer.fingerprint);
        const known = state.knownPeers.some(knownPeer => knownPeer.fingerprint === peer.fingerprint && knownPeer.trusted);
        const expanded = selected === peer.fingerprint && !connection && state.role === 'host' && peer.supportsPin;
        return <div key={peer.fingerprint} className="discovered-peer">
          <div className="list-row">
            <div className="device-icon">▣</div>
            <div className="grow">
              <h3>{peer.alias}</h3>
              <p>{peer.addresses.join(' · ')}</p>
              <p className="mono">Device ID {short(peer.fingerprint)}</p>
            </div>
            <Badge tone={connection?.caps ? 'good' : 'neutral'}>{connection ? connection.state : !peer.supportsPin ? 'Update required' : known ? 'Known device' : 'Discovered'}</Badge>
            {state.role === 'host' && !connection && peer.supportsPin && <button className="button secondary" disabled={connecting} onClick={() => { setSelected(expanded ? null : peer.fingerprint); setPin(''); }}>{expanded ? 'Cancel' : 'Connect'}</button>}
          </div>
          {expanded && <form className="pin-form" onSubmit={async event => {
            event.preventDefault();
            setConnecting(true);
            try { await command('connectPin', { fingerprint: peer.fingerprint, pin }); }
            finally { setConnecting(false); setPin(''); setSelected(null); }
          }}>
            <div>
              <h3>Connect to {peer.alias}</h3>
              <p className="muted">Match the device ID with the Share screen and enter its PIN.</p>
            </div>
            <label>Four-digit PIN<input className="pin-input" type="text" inputMode="numeric" autoComplete="off" pattern="[0-9]{4}" maxLength={4} placeholder="0000" aria-label="Four-digit PIN" value={pin} disabled={connecting} onChange={event => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))} required autoFocus /></label>
            <button className="button primary" disabled={connecting || pin.length !== 4}>{connecting ? 'Connecting…' : 'Connect with PIN'}</button>
          </form>}
        </div>;
      })}
    </div>}
  </Panel>;
}
function Overview({ state, command, navigate }: { state: MeshState; command: Command; navigate: (page: Page) => void }) {
  const active = state.nodes.filter(node => node.caps);
  const current = state.jobs.find(job => job.state === 'active');
  return <><div className="page-head"><div><p className="eyebrow">YOUR WORKSPACE</p><h1>{state.role === 'host' ? 'Cluster overview' : 'Share resources'}</h1><p>{state.role === 'host' ? 'Connect trusted computers and distribute supported workloads.' : 'Choose how much of this device to lend to a trusted host.'}</p></div>{state.role === 'host' && <button className="button primary" onClick={() => navigate('Peers')}>＋ Connect peer</button>}</div>
    {state.role === 'host' ? <><div className="metrics"><Metric label="Connected providers" value={active.length} detail={`${state.nodes.length - active.length} awaiting approval`} /><Metric label="Shared CPU slots" value={active.reduce((n, p) => n + (p.caps?.cpuSlots || 0), 0)} detail="Approved provider capacity" /><Metric label="Active jobs" value={current ? '1' : '0'} detail={`${state.jobs.filter(j => j.state === 'completed').length} completed`} /></div>
      {state.nodes.length > 0 && <Panel title="Cluster devices" subtitle="Each provider has its own resource budget." action={<button className="button subtle" onClick={() => command('disconnectAll')}>Disconnect all</button>}>
        <div className="nodes">{state.nodes.map(peer => <NodeCard key={peer.fingerprint} peer={peer} command={command} />)}</div>
      </Panel>}
      <NearbyComputers state={state} command={command} />
      <div className="two-col"><WorkerCard worker={state.worker} /><Panel title="Current workload" subtitle="Registered CPU tasks"><div className="workload"><div className="workload-icon">π</div><div><h3>Monte Carlo Pi</h3><p>Independent seeded simulation batches.</p></div></div>{current ? <JobProgress job={current} /> : <p className="muted">No active job.</p>}<button className="button secondary" onClick={() => navigate('Jobs')}>{current ? 'View job' : 'Create job'} →</button></Panel></div></> : <><ShareConsole state={state} command={command} /><WorkerCard worker={state.worker} /></>}
  </>;
}
function ShareConsole({ state, command }: { state: MeshState; command: Command }) {
  const [limits, setLimits] = useState<Caps>(state.caps);
  const sharing = state.share;
  return <div className="two-col"><Panel title="Sharing session" subtitle="Provider permission and connection status" action={<Badge tone={sharing ? 'good' : 'neutral'}>{sharing?.state || 'Offline'}</Badge>}>
    {sharing ? <><div className="sharing-banner"><span className="large-dot"/><div><h3>{sharing.host ? `Sharing with ${sharing.host}` : 'Discoverable on your network'}</h3><p>{sharing.host ? `Verified ${short(sharing.hostFingerprint || '')}` : 'A host can select this computer and enter its PIN.'}</p></div></div>
      {sharing.pin && <div className="pairing-pin-card">
        <label>Pairing PIN</label>
        <div className="pin-display" aria-label={`Pairing PIN ${sharing.pin}`}>{[...sharing.pin].map((digit, index) => <span key={index}>{digit}</span>)}</div>
        <div className="pin-identity"><span>{state.alias}</span><code className="mono">Device ID {short(state.fingerprint)}</code></div>
        <div className="pin-meta"><span>Expires {time(new Date(sharing.expires!).toISOString())}</span><span>{sharing.attemptsRemaining} attempts left</span></div>
        <div className="row"><button className="button primary" onClick={() => command('copyPin')}>Copy PIN</button><button className="button secondary" onClick={() => command('newPin')}>New PIN</button></div>
      </div>}
      {!sharing.host && !sharing.pin && !state.pairing && <div className="pin-expired"><p className="muted">Your PIN expired or was used. Generate a new one to accept a connection.</p><button className="button secondary" onClick={() => command('newPin')}>Generate PIN</button></div>}
      {sharing.host && <div className="row"><button className="button secondary" onClick={() => command('pause', sharing.state !== 'Paused')}>{sharing.state === 'Paused' ? 'Resume' : 'Pause'}</button><button className="button danger" onClick={() => command('stopSharing')}>Emergency stop</button></div>}
    </> : <Empty title="Sharing is off" text="Your computer will become discoverable when you explicitly start sharing." action={<button className="button primary" onClick={() => command('startSharing', limits)}>Start sharing</button>} />}
  </Panel><Panel title="Resource policy" subtitle="Limits are enforced on this device.">
    <form className="form" onSubmit={event => { event.preventDefault(); command('caps', limits); }}><label>CPU limit <span className="field-value">{limits.cpuPercent}%</span><input type="range" min="1" max="40" value={limits.cpuPercent} disabled={!!sharing} onChange={event => setLimits({ ...limits, cpuPercent: Number(event.target.value) })} /></label><label>Memory allocation (MiB)<input type="number" min="128" max="2048" step="128" value={limits.ramMiB} disabled={!!sharing} onChange={event => setLimits({ ...limits, ramMiB: Number(event.target.value) })} /></label><label>Session duration (minutes)<input type="number" min="1" max="60" value={limits.durationMinutes} disabled={!!sharing} onChange={event => setLimits({ ...limits, durationMinutes: Number(event.target.value) })} /></label><label className="check"><input type="checkbox" checked={limits.pluggedOnly} disabled={!!sharing} onChange={event => setLimits({ ...limits, pluggedOnly: event.target.checked })} /> Share only while plugged in</label><div className="inline-note">1 concurrent CPU task · GPU off</div><button className="button secondary" disabled={!!sharing}>Save limits</button></form>
  </Panel></div>;
}
function Peers({ state, command }: { state: MeshState; command: Command }) {
  return <><div className="page-head"><div><p className="eyebrow">NETWORK</p><h1>Peers</h1><p>Discover computers sharing on your network and connect with their PIN.</p></div></div>
    <NearbyComputers state={state} command={command} />
    <Panel title="Connected peers" subtitle="Direct encrypted sessions"><div className="nodes">{state.nodes.map(peer => <NodeCard key={peer.fingerprint} peer={peer} command={command}/>)}</div>{!state.nodes.length && <p className="muted">No active connections.</p>}</Panel>
    <Panel title="Known devices"><div className="list">{state.knownPeers.map(peer => <div className="list-row" key={peer.fingerprint}><div className="grow"><h3>{peer.alias}</h3><p className="mono">{short(peer.fingerprint)}</p></div><button className="button subtle danger-text" onClick={() => command('revoke', peer.fingerprint)}>Revoke</button></div>)}</div>{!state.knownPeers.length && <p className="muted">Your approved devices will appear here.</p>}</Panel>
  </>;
}
function JobProgress({ job }: { job: Job }) { const done = job.tasks.filter(task => task.state === 'completed').length; return <div className="usage"><span>{done} of {job.tasks.length} partitions</span><b>{Math.round(done / job.tasks.length * 100)}%</b><div className="bar"><div style={{ width: `${done / job.tasks.length * 100}%` }}/></div></div>; }
function Jobs({ state, command }: { state: MeshState; command: Command }) {
  const [samples, setSamples] = useState(1000000); const [partitions, setPartitions] = useState(4); const [seed, setSeed] = useState(42); const [local, setLocal] = useState(false);
  const active = state.jobs.some(job => job.state === 'active');
  return <><div className="page-head"><div><p className="eyebrow">COMPUTE</p><h1>Jobs</h1><p>Submit a registered workload and inspect its results.</p></div></div>
    {state.role === 'host' && <Panel title="New workload" subtitle="Monte Carlo Pi · CPU · v1">
      <div className="workload"><div className="workload-icon">π</div><div><h3>Estimate Pi</h3><p>Partition deterministic random samples across available providers.</p></div></div>
      <form className="form" onSubmit={event => { event.preventDefault(); command('previewJob', { params: { samples, partitions, seed }, local }); }}>
        <div className="three-col">
          <label>Total samples<input type="number" min="1000" max="200000000" value={samples} onChange={event => setSamples(Number(event.target.value))} /></label>
          <label>Partitions<input type="number" min="1" max="64" value={partitions} onChange={event => setPartitions(Number(event.target.value))} /></label>
          <label>Random seed<input type="number" min="0" max="4294967295" value={seed} onChange={event => setSeed(Number(event.target.value))} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={local} onChange={event => setLocal(event.target.checked)}/> Run a local baseline on this device</label>
        <button className="button primary" disabled={active || (!local && !state.nodes.some(node => node.state === 'Available'))}>Preview plan</button>
        {!local && !state.nodes.some(node => node.caps) && <p className="muted">Connect a provider or select the local baseline.</p>}
      </form>
    </Panel>}
    {state.plan && <Panel title="Review workload plan" subtitle="Deterministic planning · confirmation required">
      <div className="mini-grid">
        <div><span>Total samples</span><strong>{number(state.plan.params.samples)}</strong></div>
        <div><span>Partitions</span><strong>{state.plan.params.partitions}</strong></div>
        <div><span>Execution target</span><strong>{state.plan.local ? 'Local device' : `${state.plan.preferredPeerIds.length} available providers`}</strong></div>
        <div><span>Random seed</span><strong>{state.plan.params.seed}</strong></div>
      </div>
      <p className="muted plan-reason">{state.plan.reason}</p>
      <div className="row"><button className="button secondary" onClick={() => command('dismissPlan')}>Discard</button><button className="button primary" onClick={() => command('confirmJob', state.plan?.id)}>Confirm and run</button></div>
    </Panel>}
    <Panel title="Job history" subtitle={`${state.jobs.length} submitted workloads`}>{state.jobs.length ? state.jobs.map(job => <div className="job" key={job.id}><div className="job-title"><div><h3>Monte Carlo Pi <span className="mono subtle-text">{job.id.slice(0, 8)}</span></h3><p>{new Date(job.created).toLocaleString()} · {job.local ? 'Local baseline' : 'Distributed'} · {number(job.params.samples)} samples</p></div><Badge tone={job.state === 'completed' ? 'good' : job.state === 'failed' ? 'bad' : 'neutral'}>{job.state}</Badge></div><JobProgress job={job}/>{job.result && <div className="result"><span>Estimated π</span><strong>{job.result.pi.toFixed(8)}</strong><span>{number(job.result.hits)} hits / {number(job.result.samples)} samples</span></div>}
      <details><summary>Task partitions and attempts</summary><div className="task-list">{job.tasks.map(task => <div className="list-row" key={task.id}><div className="grow"><h3>Partition {task.index + 1}</h3><p>{number(task.task.samples)} samples · seed {task.task.seed}{task.attempts.at(-1)?.error ? ` · ${task.attempts.at(-1)?.error}` : ''}</p></div><span className="muted">{task.attempts.length} attempts</span><Badge tone={task.state === 'completed' ? 'good' : 'neutral'}>{task.state}</Badge></div>)}</div></details><div className="row">{job.state === 'active' && <button className="button danger" onClick={() => command('cancelJob', job.id)}>Cancel job</button>}{job.state === 'completed' && <button className="button secondary" onClick={() => command('exportResult', job.id)}>Export result</button>}</div></div>) : <Empty title="No jobs yet" text="Run Monte Carlo Pi to see task execution and verified result counts." />}</Panel>
  </>;
}
function Activity({ state }: { state: MeshState }) { return <><div className="page-head"><div><p className="eyebrow">OBSERVABILITY</p><h1>Activity</h1><p>Local session and workload event history.</p></div></div><Panel title="Event log">{state.events.length ? <div className="list">{state.events.map(event => <div className="list-row" key={event.id}><span className="mono event-time">{time(event.time)}</span><span className="event-type">{event.type}</span><span>{event.message}</span></div>)}</div> : <Empty title="Activity is quiet" text="Pairing, sessions, and completed work will appear here." />}</Panel></>; }
function Settings({ state, command }: { state: MeshState; command: Command }) { const [name, setName] = useState(state.alias); return <><div className="page-head"><div><p className="eyebrow">PREFERENCES</p><h1>Settings</h1><p>Manage your device identity and local runtime.</p></div></div><Panel title="Device identity"><form className="form" onSubmit={event => { event.preventDefault(); command('alias', name); }}><label>Display name<input value={name} maxLength={48} onChange={event => setName(event.target.value)} required/></label><label>Device fingerprint<code className="fingerprint">{state.fingerprint}</code></label><button className="button primary">Save name</button></form></Panel><WorkerCard worker={state.worker}/><Panel title="AI planning"><Badge>Local deterministic scheduler</Badge><p className="muted">Optional ChatGPT authorization is planned for Phase 6.</p></Panel></>; }
function PairingDialog({ state, command }: { state: MeshState; command: Command }) { const request = state.pairing; if (!request) return null; return <div className="overlay"><section className="modal" role="dialog" aria-modal="true" aria-labelledby="pair-title"><Badge tone="accent">Permission request</Badge><h2 id="pair-title">Allow {request.alias} to share your computer?</h2><p>Confirm this fingerprint with your intended friend before approving. They may submit registered CPU tasks within your selected resource limits.</p><code className="fingerprint">{request.fingerprint}</code><div className="mini-grid"><div><span>CPU cap</span><strong>{state.caps.cpuPercent}%</strong></div><div><span>RAM cap</span><strong>{state.caps.ramMiB} MiB</strong></div></div><p className="muted">Request expires {time(new Date(request.expires).toISOString())}</p><div className="row"><button className="button secondary" onClick={() => command('pair', { id: request.id, approved: false })}>Decline</button><button className="button primary" onClick={() => command('pair', { id: request.id, approved: true })}>Approve host</button></div></section></div>; }

function App() {
  const [state, setState] = useState<MeshState | null>(null); const [page, setPage] = useState<Page>('Overview'); const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  useEffect(() => { const off = window.peerMesh.subscribe(setState); window.peerMesh.command('snapshot').then(response => setState(response.state)).catch(error => setError(error.message)); return off; }, []);
  const command: Command = async (name, input) => { setError(''); setNotice(''); try { const response = await window.peerMesh.command(name, input); setState(response.state); if (!response.ok) setError(response.error || 'Operation failed'); else if (name === 'copyPin') setNotice('PIN copied to clipboard.'); else if (name === 'copyInvitation') setNotice('Invitation copied to clipboard.'); else if (name === 'caps' || name === 'alias') setNotice('Settings saved.'); } catch (error) { setError(error instanceof Error ? error.message : 'Operation failed'); } };
  if (!state) return <div className="loading"><div className="logo-symbol">✳</div><h1>PeerMesh</h1><p>{error || 'Starting local services…'}</p></div>;
  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><div className="logo-symbol">✳</div><div><strong>PeerMesh</strong><span>Personal compute</span></div></div>
      <div className="role-switch">
        <button className={state.role === 'host' ? 'selected' : ''} onClick={() => { command('role', 'host'); setPage('Overview'); }}>Host</button>
        <button className={state.role === 'share' ? 'selected' : ''} onClick={() => { command('role', 'share'); setPage('Overview'); }}>Share</button>
      </div>
      <nav>{pages.map(item => <button key={item.name} className={page === item.name ? 'nav-active' : ''} onClick={() => setPage(item.name)}><span className="nav-icon">{item.icon}</span>{item.name}</button>)}</nav>
      <div className="sidebar-footer">
        <Badge tone={state.worker ? 'good' : 'bad'}>{state.worker ? 'Worker online' : 'Worker offline'}</Badge>
        <div className="profile"><div className="avatar">{state.alias[0]?.toUpperCase()}</div><div><strong>{state.alias}</strong><span>{short(state.fingerprint)}</span></div></div>
        <div className="version">PeerMesh 0.1.0 · development</div>
      </div>
    </aside>
    <main>
      <header className="topbar"><span>{page}</span><div className="row"><Badge tone={state.share ? 'good' : 'neutral'}>{state.share ? state.share.state : state.nodes.length ? `${state.nodes.length} peer connections` : 'Local mode'}</Badge>{state.share && <button className="button danger small" onClick={() => command('stopSharing')}>Stop sharing</button>}</div></header>
      <div className="content">
        {(error || state.error) && <div className="alert" role="alert"><span>{error || state.error}</span><button onClick={() => { setError(''); command('clearError'); }} aria-label="Dismiss error">×</button></div>}
        {notice && <div className="notice" role="status">{notice}</div>}
        {page === 'Overview' && <Overview state={state} command={command} navigate={setPage} />}
        {page === 'Peers' && <Peers state={state} command={command} />}
        {page === 'Jobs' && <Jobs state={state} command={command} />}
        {page === 'Activity' && <Activity state={state} />}
        {page === 'Settings' && <Settings state={state} command={command} />}
      </div>
    </main>
    <PairingDialog state={state} command={command}/>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
