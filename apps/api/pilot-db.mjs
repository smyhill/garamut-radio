import pg from 'pg'

const { Pool } = pg

const schema = `
  CREATE TABLE IF NOT EXISTS garamut_accounts (
    id uuid PRIMARY KEY, email text UNIQUE NOT NULL, role text NOT NULL CHECK (role IN ('admin', 'listener')),
    password_hash text, created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS garamut_invites (
    digest text PRIMARY KEY, account_id uuid UNIQUE NOT NULL REFERENCES garamut_accounts ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );
  CREATE TABLE IF NOT EXISTS garamut_sessions (
    digest text PRIMARY KEY, account_id uuid NOT NULL REFERENCES garamut_accounts ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX IF NOT EXISTS garamut_sessions_account_idx ON garamut_sessions (account_id);
  CREATE TABLE IF NOT EXISTS garamut_listening (
    account_id uuid PRIMARY KEY REFERENCES garamut_accounts ON DELETE CASCADE,
    state jsonb NOT NULL, writer text, stamp bigint NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS garamut_catalog (
    id integer PRIMARY KEY CHECK (id = 1), version bigint NOT NULL DEFAULT 1, state jsonb NOT NULL
  );
`

export async function openPilotDatabase(connectionString, { exclusive = false, onError = () => {} } = {}) {
  const pool = new Pool({ connectionString, max: 8, connectionTimeoutMillis: 5000 })
  pool.on('error', onError)
  let lease
  let leaseLost = false
  try {
    if (exclusive) {
      lease = await pool.connect()
      const result = await lease.query('SELECT pg_try_advisory_lock($1, $2) AS held', [93705282, 151475202])
      if (!result.rows[0].held) throw Error('Another private pilot process is already using this database.')
      lease.on('error', error => { leaseLost = true; onError(error) })
    }
    await pool.query(schema)
  } catch (error) {
    lease?.release(true)
    await pool.end()
    throw error
  }

  function query(text, values) {
    if (leaseLost) throw Error('The private pilot lost its database lease.')
    return pool.query(text, values)
  }

  async function transaction(action) {
    if (leaseLost) throw Error('The private pilot lost its database lease.')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await action(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  return {
    query,
    transaction,
    async close() {
      lease?.release(true)
      await pool.end()
    },
    async catalog() {
      return (await query('SELECT state, version FROM garamut_catalog WHERE id = 1')).rows[0] ?? null
    },
    async seedCatalog(state) {
      return (await query('INSERT INTO garamut_catalog (id, state) VALUES (1, $1) RETURNING version', [state])).rows[0].version
    },
    async saveCatalog(state, version) {
      const result = await query('UPDATE garamut_catalog SET state = $1, version = version + 1 WHERE id = 1 AND version = $2 RETURNING version', [state, version])
      if (!result.rowCount) throw Error('The catalog changed in another process.')
      return result.rows[0].version
    },
  }
}
