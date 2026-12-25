import { Client } from 'pg'
import { afterEach, expect, it, vi } from 'vitest'

import { db } from '../../src/server/db'

afterEach(() => {
  vi.restoreAllMocks()
})

it('survives the database dropping an idle connection', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const idle = await db.query<{ pid: number }>('select pg_backend_pid() as pid')

  const admin = new Client({ connectionString: process.env.DATABASE_URL })
  await admin.connect()
  await admin.query('select pg_terminate_backend($1)', [idle.rows[0].pid])
  await admin.end()

  await vi.waitFor(() =>
    expect(log).toHaveBeenCalledWith(
      '[db] idle client error',
      'terminating connection due to administrator command',
    ),
  )
  const next = await db.query<{ ok: number }>('select 1 as ok')
  expect(next.rows).toEqual([{ ok: 1 }])
})
