import { Copy } from 'lucide-react'
import { useRef, useState, type FormEvent } from 'react'
import { adminRequest } from './admin-data'
import { Modal } from './components'

export function AdminInvitations({ close }: { close: () => void }) {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const field = useRef<HTMLInputElement>(null)

  async function generate(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setUrl('')
    setNotice('')
    try {
      const { url: link } = await adminRequest<{ url: string }>('/invitations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }),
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
    <p className="muted">Create a listener invitation for one person. The link works once and expires in 24 hours.</p>
    <form className="listener-link invitation-form" onSubmit={generate}>
      <label>Email address<input type="email" autoComplete="off" required maxLength={254} value={email} onChange={event => {
        setEmail(event.target.value)
        setUrl('')
        setError('')
        setNotice('')
      }} /></label>
      <button type="submit" className="solid-button" disabled={busy || !email.trim()}>{busy ? 'Creating link…' : 'Create link'}</button>
    </form>
    {error && <p className="admin-error cover-feedback" role="alert">{error}</p>}
    {url && <div className="listener-link invitation-form">
      <label>Invitation link<input ref={field} type="text" value={url} readOnly onFocus={event => event.currentTarget.select()} /></label>
      <button className="secondary-button" type="button" onClick={() => void copy()}><Copy aria-hidden="true" /> Copy link</button>
    </div>}
    {notice && <p className="muted cover-feedback" role="status">{notice}</p>}
  </Modal>
}
