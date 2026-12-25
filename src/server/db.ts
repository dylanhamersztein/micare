import { Pool } from 'pg'
import type { QueryResult, QueryResultRow } from 'pg'

import { env } from '../env.server'

let pool: Pool | undefined

function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: env.DATABASE_URL })
    // Node exits on an unhandled `error`. Log only the message: pg attaches the
    // whole client, connection details included, to the error.
    pool.on('error', (error) =>
      console.error('[db] idle client error', error.message),
    )
  }
  return pool
}

export const db = {
  query<T extends QueryResultRow>(
    text: string,
    params?: ReadonlyArray<unknown>,
  ): Promise<QueryResult<T>> {
    return getPool().query<T>(text, params as unknown[])
  },
}
