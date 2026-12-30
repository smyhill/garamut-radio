import { issueInvite } from '../apps/api/pilot-auth.mjs'
import { pilotConfig } from '../apps/api/pilot-config.mjs'
import { openPilotDatabase } from '../apps/api/pilot-db.mjs'

const [action, argument, address] = process.argv.slice(2)
if (!((action === 'invite' && address) || (action === 'reset' && argument))) {
  throw Error('Use: npm run pilot:account -- invite admin|listener email, or npm run pilot:account -- reset email')
}
const config = pilotConfig()
const db = await openPilotDatabase(config.databaseUrl)
try {
  const token = await issueInvite(db, address ?? argument, argument, { reset: action === 'reset' })
  const link = new URL('/', config.site)
  link.hash = new URLSearchParams({ invite: token }).toString()
  console.log(link.href)
} finally {
  await db.close()
}
