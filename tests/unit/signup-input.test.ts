import { describe, expect, it } from 'vitest'

import { signupInputSchema, signupRequestSchema } from '../../src/signup-input'

const valid = {
  fullName: 'Jane Smith',
  professionCode: 'optician',
  gocNumber: '01-123456', // digit-prefix optometrist; "D-17909" (dispensing) is also valid
  email: 'jane@smithoptical.example.co.uk',
}

describe('signupInputSchema', () => {
  it('accepts a well-formed signup payload', () => {
    expect(signupInputSchema.parse(valid)).toEqual(valid)
  })

  it('trims surrounding whitespace from the full name', () => {
    expect(
      signupInputSchema.parse({ ...valid, fullName: '  Jane Smith  ' }),
    ).toMatchObject({ fullName: 'Jane Smith' })
  })

  it('lowercases the email, so one address has one spelling', () => {
    expect(
      signupInputSchema.parse({ ...valid, email: ' Jane@Example.CO.UK ' }),
    ).toMatchObject({ email: 'jane@example.co.uk' })
  })

  it('rejects an empty full name', () => {
    expect(
      signupInputSchema.safeParse({ ...valid, fullName: '' }).success,
    ).toBe(false)
  })

  it('accepts a letter-prefix GOC number (e.g. dispensing optician)', () => {
    expect(
      signupInputSchema.safeParse({ ...valid, gocNumber: 'D-17909' }).success,
    ).toBe(true)
  })

  it('rejects a GOC number that does not match the prefix-hyphen-digits shape', () => {
    expect(
      signupInputSchema.safeParse({ ...valid, gocNumber: '12345' }).success,
    ).toBe(false)
    expect(
      signupInputSchema.safeParse({ ...valid, gocNumber: '01_123456' }).success,
    ).toBe(false)
  })

  it('rejects an invalid email', () => {
    expect(
      signupInputSchema.safeParse({ ...valid, email: 'not-an-email' }).success,
    ).toBe(false)
  })

  it('rejects an unknown profession code', () => {
    expect(
      signupInputSchema.safeParse({ ...valid, professionCode: 'physio' })
        .success,
    ).toBe(false)
  })
})

describe('signupRequestSchema', () => {
  it('accepts a submission that says it is a retry', () => {
    expect(signupRequestSchema.parse({ ...valid, retry: true })).toMatchObject({
      retry: true,
    })
  })

  it('treats a first submission as not a retry', () => {
    expect(signupRequestSchema.parse(valid).retry).toBeUndefined()
  })

  it('rejects a retry flag that is not a boolean', () => {
    expect(
      signupRequestSchema.safeParse({ ...valid, retry: 'yes' }).success,
    ).toBe(false)
  })
})
