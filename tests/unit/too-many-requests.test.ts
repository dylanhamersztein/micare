import { afterEach, expect, it, vi } from 'vitest'

import {
  TooManyRequestsError,
  fetchServerFn,
} from '../../src/too-many-requests'

afterEach(() => vi.unstubAllGlobals())

function stubResponse(status: number): Response {
  const response = Response.json(
    { error: { code: String(status), message: 'From the server' } },
    { status },
  )
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))
  return response
}

it('names a 429, so a form can say to wait', async () => {
  stubResponse(429)
  await expect(fetchServerFn('/_serverFn/x')).rejects.toBeInstanceOf(
    TooManyRequestsError,
  )
})

it.each([200, 404, 500])('hands a %i back untouched', async (status) => {
  const response = stubResponse(status)
  await expect(fetchServerFn('/_serverFn/x')).resolves.toBe(response)
})
