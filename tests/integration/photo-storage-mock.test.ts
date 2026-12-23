import { describe, expect, it } from 'vitest'

import { uploadProfilePhoto } from '../../src/server/photo-storage'

describe('uploadProfilePhoto (SUPABASE_STORAGE_MOCK=true)', () => {
  it('returns a JPEG data URL encoding the buffer', async () => {
    const buffer = Buffer.from('not-a-real-image')
    const url = await uploadProfilePhoto({ shortId: 'abcd1234', buffer })
    expect(url).toBe(`data:image/jpeg;base64,${buffer.toString('base64')}`)
  })
})
