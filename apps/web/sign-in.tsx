import { useEffect, useState, type FormEvent } from 'react'
import { BrandLink } from './components'

export type Account = { id: string; email: string; role: 'admin' | 'listener' }
export type Access = { private: boolean; account: Account | null }

export async function authRequest(path: string, body?: object): Promise<Access> {
  const response = await fetch('/api/auth/' + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (response.status === 204) return { private: true, account: null }
  const result = await response.json()
  if (!response.ok) throw Error(result.message ?? 'Garamut Radio is temporarily unavailable.')
  return result
}

export function SignIn({ signedIn, message }: { signedIn: (access: Access) => void; message?: string }) {
  const [invite, setInvite] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('invite'))
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  useEffect(() => {
    if (invite) window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
  }, [invite])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (invite && password !== confirm) { setProblem('The passwords don’t match.'); return }
    setBusy(true)
    setProblem('')
    try {
      const result = await authRequest(invite ? 'activate' : 'sign-in', invite ? { invite, password } : { email, password })
      setPassword('')
      setConfirm('')
      signedIn(result)
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return <div className="app private-access">
    <header className="site-header wrap"><BrandLink /></header>
    <main id="main" className="sign-in-page wrap">
      <div className="sign-in-card">
        <h1>{invite ? 'Set your password' : 'Sign in'}</h1>
        <p className="muted">{invite ? 'Use at least 12 characters to activate your invitation.' : message ?? 'Garamut Radio is a private station. Sign in to listen.'}</p>
        <form className="sign-in-form" onSubmit={submit}>
          {!invite && <label>Email address<input type="email" required autoComplete="username" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>}
          <label>Password<input type={show ? 'text' : 'password'} minLength={invite ? 12 : undefined} maxLength={512} required
            autoComplete={invite ? 'new-password' : 'current-password'} value={password} onChange={event => setPassword(event.target.value)} /></label>
          {invite && <label>Confirm password<input type={show ? 'text' : 'password'} minLength={12} maxLength={512} required
            autoComplete="new-password" value={confirm} onChange={event => setConfirm(event.target.value)} /></label>}
          <label className="show-password"><input type="checkbox" checked={show} onChange={event => setShow(event.target.checked)} /> Show password</label>
          {problem && <p className="admin-error" role="alert">{problem}</p>}
          <button className="solid-button" type="submit" disabled={busy}>{busy ? 'Signing in…' : invite ? 'Activate account' : 'Sign in'}</button>
          {invite && <button className="back" type="button" disabled={busy} onClick={() => { setInvite(null); setProblem(''); setPassword(''); setConfirm('') }}>Use an existing account</button>}
        </form>
      </div>
    </main>
  </div>
}
