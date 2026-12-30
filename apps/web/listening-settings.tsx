import { Clock3, Link2, Moon } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Modal } from './components'
import type { ListeningSync } from './listening-sync'
import type { Player } from './player'
import { time } from './types'
import type { Account } from './sign-in'

export function ListeningSettings({ player, listening, close, account, signOut }: {
  player: Player; listening: ListeningSync; close: () => void; account?: Account | null; signOut?: () => Promise<void>
}) {
  const [now, setNow] = useState(Date.now)
  const [code, setCode] = useState('')
  const [issued, setIssued] = useState<{ code: string; expiresAt: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [notice, setNotice] = useState('')
  const timer = player.sleepTimer
  const album = player.mode === 'collection' ? player.activeTrack : undefined
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [])

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setProblem('')
    setNotice('')
    try { await action() } catch (error) { setProblem((error as Error).message) } finally { setBusy(false) }
  }

  function link(event: FormEvent) {
    event.preventDefault()
    void run(async () => {
      await listening.link(code)
      setCode('')
      setNotice('This device is linked.')
    })
  }

  return <Modal title="Listening settings" close={() => { if (!busy) close() }}>
    <section className="listener-settings-section" aria-labelledby="sleep-title">
      <h3 id="sleep-title"><Moon aria-hidden="true" /><span>Sleep timer</span></h3>
      <p className="muted">Stop playback on this device.</p>
      <div className="listener-actions sleep-options">
        {[15, 30, 60].map(minutes => <button key={minutes} className="secondary-button" onClick={() => {
          const start = Date.now()
          setNow(start)
          player.setSleep({ until: start + minutes * 60_000 })
        }}>{minutes} min</button>)}
        {album && <button className="secondary-button" aria-pressed={Boolean(timer && 'albumId' in timer)}
          onClick={() => player.setSleep({ albumId: album.albumId })}>End of album</button>}
      </div>
      {timer && <div className="sleep-running"><Clock3 aria-hidden="true" />
        <span>{'until' in timer ? time(Math.ceil((timer.until - now) / 1000)) + ' remaining' : 'After this album'}</span>
        <button className="secondary-button" onClick={() => player.setSleep(null)}>Cancel timer</button>
      </div>}
    </section>
    <section className="listener-settings-section" aria-labelledby="link-title">
      <h3 id="link-title"><Link2 aria-hidden="true" /><span>Device sync</span></h3>
      {listening.usesAccount ? <p className="muted">Sign in with this account on your other devices to sync favorites, playlists, and collection progress.</p> : listening.linked ? <>
        <p className="muted">{listening.status === 'connected' ? 'Favorites, playlists and collection progress are shared.' :
          listening.status === 'expired' ? 'This link has expired. Disconnect to link again.' : 'Waiting for the sync server.'}</p>
        <div className="listener-actions">
          <button className="solid-button" disabled={busy || listening.status === 'expired'} onClick={() => void run(async () => setIssued(await listening.code()))}>Get a link code</button>
          <button className="secondary-button" disabled={busy} onClick={() => void run(async () => {
            await listening.disconnect()
            setIssued(null)
            setNotice('This device is disconnected.')
          })}>Disconnect this device</button>
        </div>
        {issued && <div className="pair-code">
          {issued.expiresAt > now ? <>
            <p className="muted">Enter this one-time code on another device within five minutes.</p>
            <output aria-label="Device link code">{issued.code.slice(0, 5)}-{issued.code.slice(5)}</output>
          </> : <p className="muted">This code expired. Get a new code to continue.</p>}
        </div>}
      </> : <>
        <div className="device-setup">
          <p className="muted">Use the same station address on both devices.</p>
          <button className="solid-button" disabled={busy} onClick={() => void run(async () => {
            const queue = player.getQueue()
            await listening.create(queue.ids.length ? queue : null)
            setIssued(await listening.code())
          })}>Set up sync</button>
        </div>
        <form className="listener-link device-link-form" onSubmit={link}>
          <label>Link code<input maxLength={14} autoComplete="off" autoCapitalize="characters" spellCheck={false} value={code}
            onChange={event => setCode(event.target.value)} placeholder="Enter a code" /></label>
          <button className="secondary-button" type="submit" disabled={busy || !code.trim()}>Link this device</button>
        </form>
      </>}
      {problem && !account && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
      {notice && <p className="muted cover-feedback" role="status">{notice}</p>}
    </section>
    {account && <section className="listener-settings-section" aria-labelledby="account-title">
      <h3 id="account-title">Account</h3>
      <p className="muted account-email">{account.email}</p>
      <button className="secondary-button account-signout" disabled={busy} onClick={() => void run(async () => { await signOut?.() })}>Sign out</button>
      {problem && <p className="admin-error cover-feedback" role="alert">{problem}</p>}
    </section>}
  </Modal>
}
