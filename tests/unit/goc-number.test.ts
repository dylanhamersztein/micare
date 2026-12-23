import { describe, expect, it } from 'vitest'

import {
  GOC_NUMBER_ERROR,
  GOC_NUMBER_HELP,
  gocNumberSchema,
} from '../../src/goc-number'

// The copy outlines the format in words and never shows a number: the register
// is public, so any plausible example is liable to be somebody's registration.
// Both prefix shapes are still named, so nobody can narrow the text to digits
// and leave a dispensing optician believing their own number is malformed.
describe.each([
  ['the help text', GOC_NUMBER_HELP],
  ['the error copy', GOC_NUMBER_ERROR],
])('%s', (_name, copy) => {
  it('shows no registration number', () => {
    expect(copy).not.toMatch(/\d/)
  })

  it('outlines both prefix shapes and the digit run', () => {
    expect(copy).toMatch(/two digits or one to two letters/i)
    expect(copy).toMatch(/hyphen/i)
    expect(copy).toMatch(/four to six digits/i)
  })
})

describe('gocNumberSchema', () => {
  it('rejects a malformed number with the same words the help text uses', () => {
    const result = gocNumberSchema.safeParse('not-a-goc-number')

    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe(GOC_NUMBER_ERROR)
  })

  it('accepts the shortest and longest digit runs the register uses', () => {
    expect(gocNumberSchema.safeParse('01-1234').success).toBe(true)
    expect(gocNumberSchema.safeParse('01-123456').success).toBe(true)
    expect(gocNumberSchema.safeParse('01-123').success).toBe(false)
    expect(gocNumberSchema.safeParse('01-1234567').success).toBe(false)
  })

  it('accepts the prefixes the copy describes and no others', () => {
    for (const prefix of ['01', 'D', 'SO']) {
      expect(gocNumberSchema.safeParse(`${prefix}-12345`).success).toBe(true)
    }
    for (const prefix of ['1', '012', 'ABC', '']) {
      expect(gocNumberSchema.safeParse(`${prefix}-12345`).success).toBe(false)
    }
  })
})
