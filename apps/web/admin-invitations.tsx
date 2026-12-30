import { ChevronDown, Copy } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { adminRequest } from './admin-data'
import { Modal } from './components'
import type { Account } from './sign-in'

export function AdminInvitations({ close }: { close: () => void }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<Account['role']>('listener')
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const field = useRef<HTMLInputElement>(null)

  function clearResult() {
    setError('')
    setUrl('')
    setNotice('')
  }

  async function generate(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    clearResult()
    try {
      const { url: link } = await adminRequest<{ url: string }>('/invitations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, role }),
      })
      setUrl(link)
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setNotice('Link copied.')
    } catch {
      field.current?.focus()
      field.current?.select()
      setNotice('The link is selected and ready to copy.')
    }
  }

  return <Modal title="Invite a member" close={() => { if (!busy) close() }}>
    <p className="muted">The link works once and expires in 24 hours.</p>
    <form className="listener-link invitation-form" onSubmit={generate}>
      <label>Email address<input type="email" autoComplete="off" required maxLength={254} disabled={busy} value={email} onChange={event => {
        setEmail(event.target.value)
        clearResult()
      }} /></label>
      <label>Account role<span className="invitation-select">
        <select value={role} disabled={busy} aria-describedby="invitation-role-description" onChange={event => {
          setRole(event.target.value === 'admin' ? 'admin' : 'listener')
          clearResult()
        }}>
          <option value="listener">Listener</option>
          <option value="admin">Admin</option>
        </select>
        <ChevronDown aria-hidden="true" />
      </span></label>
      <p id="invitation-role-description" className="muted">{role === 'admin' ? 'Admins can manage the collection and radio rotation, and invite new members.' : 'Listeners can tune into Radio and play tracks from Collection.'}</p>
      <button type="submit" className="solid-button" disabled={busy || !email.trim()}>{busy ? 'Creating link…' : 'Create link'}</button>
    </form>
    {error && <p className="admin-error cover-feedback" role="alert">{error}</p>}
    {url && <div className="listener-link invitation-result">
      <label>{role === 'admin' ? 'Admin invitation link' : 'Listener invitation link'}<input ref={field} type="text" value={url} readOnly onFocus={event => event.currentTarget.select()} /></label>
      <button className="secondary-button" type="button" onClick={() => void copy()}><Copy aria-hidden="true" /> Copy link</button>
    </div>}
    {notice && <p className="muted cover-feedback" role="status">{notice}</p>}
  </Modal>
}
