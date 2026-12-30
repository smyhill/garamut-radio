import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import cookie from '@fastify/cookie'

const derive = promisify(scrypt)
const options = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const tokenPattern = /^[A-Za-z0-9_-]{43}$/u
const duration = 60 * 60 * 24 * 14
const digest = token => createHash('sha256').update(token).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
const harmless = new Set(['GET', 'HEAD', 'OPTIONS'])
const unlockedStatic = /^(?:\/assets\/[\w.-]+|\/garamut\.png|\/ridge\.png)$/u
const emailOf = value => typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim()) ? value.trim().toLowerCase() : null

function passwordOf(value, setting) {
  if (typeof value !== 'string' || !value || Buffer.byteLength(value) > 512 || (setting && [...value].length < 12)) return null
  return value
}

async function makePassword(password) {
  const salt = randomBytes(16).toString('hex')
  const key = await derive(password, salt, 32, options)
  return salt + ':' + key.toString('hex')
}

async function matchesPassword(password, stored) {
  const [salt, key] = (stored ?? '').split(':')
  const valid = /^[a-f0-9]{32}$/.test(salt) && /^[a-f0-9]{64}$/.test(key ?? '')
  const expected = valid ? Buffer.from(key, 'hex') : Buffer.alloc(32)
  const actual = await derive(password, valid ? salt : '0'.repeat(32), 32, options)
  return timingSafeEqual(expected, actual) && valid
}

export async function issueInvite(db, email, role, { reset = false } = {}) {
  const address = emailOf(email)
  if (!address || (!reset && !['admin', 'listener'].includes(role))) throw Object.assign(Error('Enter a valid email and an admin or listener role.'), { statusCode: 400 })
  const token = secret()
  await db.transaction(async client => {
    if (!reset) await client.query('INSERT INTO garamut_accounts (id, email, role) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING', [randomUUID(), address, role])
    const { rows: [account] } = await client.query('SELECT id, role, password_hash FROM garamut_accounts WHERE email = $1 FOR UPDATE', [address])
    if (reset) {
      if (!account) throw Error('There is no account for that email.')
      await client.query('UPDATE garamut_accounts SET password_hash = NULL WHERE id = $1', [account.id])
      await client.query('DELETE FROM garamut_sessions WHERE account_id = $1', [account.id])
    } else if (account.password_hash) {
      throw Object.assign(Error('An account already exists for that email.'), { statusCode: 409 })
    } else if (account.role !== role) {
      await client.query('UPDATE garamut_accounts SET role = $1 WHERE id = $2', [role, account.id])
    }
    await client.query(`INSERT INTO garamut_invites (digest, account_id, expires_at)
      VALUES ($1, $2, now() + interval '24 hours')
      ON CONFLICT (account_id) DO UPDATE SET digest = EXCLUDED.digest, expires_at = EXCLUDED.expires_at`, [digest(token), account.id])
  })
  return token
}

export async function bootstrapOwner(db, email, invitationDigest) {
  if (!email && !invitationDigest) return
  const address = emailOf(email)
  if (!address || !/^[a-f0-9]{64}$/u.test(invitationDigest ?? '')) throw Error('Set a valid first owner email and invitation digest.')
  await db.transaction(async client => {
    const { rows } = await client.query("SELECT id FROM garamut_accounts WHERE role = 'admin' LIMIT 1")
    if (rows.length) return
    const id = randomUUID()
    await client.query("INSERT INTO garamut_accounts (id, email, role) VALUES ($1, $2, 'admin')", [id, address])
    await client.query("INSERT INTO garamut_invites (digest, account_id, expires_at) VALUES ($1, $2, now() + interval '24 hours')", [invitationDigest, id])
  })
}

export async function registerPilotAuth(app, { db, site, ownerEmail }) {
  await app.register(cookie)
  app.decorateRequest('account', null)
  const secure = site.protocol === 'https:'
  const sessionCookie = secure ? '__Host-garamut_session' : 'garamut_session'
  const cookieOptions = { httpOnly: true, secure, sameSite: 'strict', path: '/' }
  const attempts = new Map()
  let hashing = 0

  function sessionId(request) {
    const value = request.cookies[sessionCookie]
    return value && tokenPattern.test(value) ? digest(value) : null
  }

  async function accountOf(request) {
    const id = sessionId(request)
    if (!id) return null
    const { rows: [row] } = await db.query(`SELECT a.id, a.email, a.role FROM garamut_sessions s
      JOIN garamut_accounts a ON a.id = s.account_id
      WHERE s.digest = $1 AND s.expires_at > now() AND a.password_hash IS NOT NULL`, [id])
    return row ? { ...row, session: id } : null
  }

  function limited(ip) {
    const now = Date.now()
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key)
    const window = attempts.get(ip) ?? { count: 0, until: now + 60_000 }
    if (++window.count > 12 || hashing >= 3) return true
    attempts.set(ip, window)
    return false
  }

  function publicAccount(account) {
    return account ? { id: account.id, email: account.email, role: account.role } : null
  }

  async function createSession(client, request, id) {
    const prior = sessionId(request)
    if (prior) await client.query('DELETE FROM garamut_sessions WHERE digest = $1', [prior])
    await client.query('DELETE FROM garamut_sessions WHERE expires_at <= now() AND account_id = $1', [id])
    const token = secret()
    await client.query("INSERT INTO garamut_sessions (digest, account_id, expires_at) VALUES ($1, $2, now() + interval '14 days')", [digest(token), id])
    return token
  }

  app.addHook('onRequest', async (request, reply) => {
    const access = request.routeOptions.config?.access
    if (access === 'health') return
    if (request.headers.host !== site.host) return reply.code(421).send({ message: 'Open the configured Garamut Radio address.' })
    if (!harmless.has(request.method) && (request.headers.origin !== site.origin || request.headers['sec-fetch-site'] === 'cross-site')) {
      return reply.code(403).send({ message: 'Open Garamut Radio directly to make changes.' })
    }
    const path = request.url.split('?', 1)[0]
    if (request.routeOptions.url === '/*' && unlockedStatic.test(path)) return
    reply.header('Cache-Control', 'private, no-store')
    if (access === 'public') return
    request.account = await accountOf(request)
    if (!request.account) return reply.code(401).send({ message: 'Sign in to Garamut Radio.' })
    if (access === 'admin' && request.account.role !== 'admin') return reply.code(403).send({ message: 'An admin account is required.' })
  })

  const open = { config: { access: 'public' }, bodyLimit: 4096 }
  app.get('/api/auth/session', open, async request => ({ private: true, account: publicAccount(await accountOf(request)) }))
  app.post('/api/admin/invitations', { config: { access: 'admin' }, bodyLimit: 4096 }, async (request, reply) => {
    const email = emailOf(request.body?.email)
    const { role = 'listener' } = request.body ?? {}
    if (email && email === emailOf(ownerEmail)) return reply.code(409).send({ message: 'The station owner account is managed separately.' })
    try {
      const token = await issueInvite(db, email, role)
      const link = new URL('/', site)
      link.hash = new URLSearchParams({ invite: token }).toString()
      return reply.code(201).send({ url: link.href })
    } catch (error) {
      if (![400, 409].includes(error.statusCode)) throw error
      return reply.code(error.statusCode).send({ message: error.message })
    }
  })
  app.post('/api/auth/sign-in', open, async (request, reply) => {
    const email = emailOf(request.body?.email)
    const password = passwordOf(request.body?.password, false)
    if (!email || !password) return reply.code(400).send({ message: 'Enter your email and password.' })
    if (limited(request.ip)) return reply.code(429).send({ message: 'Wait a minute before trying again.' })
    hashing++
    try {
      const { rows: [account] } = await db.query('SELECT id, email, role, password_hash FROM garamut_accounts WHERE email = $1', [email])
      if (!await matchesPassword(password, account?.password_hash)) return reply.code(401).send({ message: 'That email or password didn’t match.' })
      const token = await db.transaction(async client => {
        const { rows: [current] } = await client.query('SELECT password_hash FROM garamut_accounts WHERE id = $1 FOR UPDATE', [account.id])
        return current?.password_hash === account.password_hash ? createSession(client, request, account.id) : null
      })
      if (!token) return reply.code(401).send({ message: 'That email or password didn’t match.' })
      reply.setCookie(sessionCookie, token, { ...cookieOptions, maxAge: duration })
      return { private: true, account: publicAccount(account) }
    } finally {
      hashing--
    }
  })

  app.post('/api/auth/activate', open, async (request, reply) => {
    const { invite } = request.body ?? {}
    const password = passwordOf(request.body?.password, true)
    if (!password || typeof invite !== 'string' || !tokenPattern.test(invite)) return reply.code(400).send({ message: 'Use a valid invitation and a password of at least 12 characters.' })
    if (limited(request.ip)) return reply.code(429).send({ message: 'Wait a minute before trying again.' })
    const key = digest(invite)
    hashing++
    try {
      const check = await db.query('SELECT account_id FROM garamut_invites WHERE digest = $1 AND expires_at > now()', [key])
      const id = check.rows[0]?.account_id
      if (!id) return reply.code(400).send({ message: 'This invitation has expired or has already been used.' })
      const hash = await makePassword(password)
      const result = await db.transaction(async client => {
        const { rows: [account] } = await client.query('SELECT id, email, role, password_hash FROM garamut_accounts WHERE id = $1 FOR UPDATE', [id])
        if (!account || account.password_hash) return null
        const removed = await client.query('DELETE FROM garamut_invites WHERE digest = $1 AND account_id = $2 AND expires_at > now()', [key, id])
        if (!removed.rowCount) return null
        await client.query('UPDATE garamut_accounts SET password_hash = $1 WHERE id = $2', [hash, id])
        return { account, token: await createSession(client, request, id) }
      })
      if (!result) return reply.code(400).send({ message: 'This invitation has expired or has already been used.' })
      reply.setCookie(sessionCookie, result.token, { ...cookieOptions, maxAge: duration })
      return { private: true, account: publicAccount(result.account) }
    } finally {
      hashing--
    }
  })

  app.post('/api/auth/sign-out', open, async (request, reply) => {
    const id = sessionId(request)
    if (id) await db.query('DELETE FROM garamut_sessions WHERE digest = $1', [id])
    reply.clearCookie(sessionCookie, cookieOptions).code(204).send()
  })
}
