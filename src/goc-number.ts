// What a GOC registration number looks like, in one place. Shared by the
// public /signup form (src/signup-input.ts) and the operator's manual
// re-verification payload (src/manual-verify-input.ts) — both hand the value
// to the same register lookup, so both have to agree on the shape.
//
// The prefix is either two digits (optometrists) or a one- or two-letter code
// (D for dispensing opticians, SO and SD for students). The trailing digit run
// is observed to vary between four and six digits across registers, so the
// pattern is permissive on length and uppercase-normalised before matching.

import { z } from 'zod'

const GOC_NUMBER_PATTERN = /^(?:\d{2}|[A-Z]{1,2})-\d{4,6}$/

// The words for that pattern, kept beside it. The format is outlined and never
// illustrated: the register is public, so an example number is liable to be
// somebody's. Both prefix shapes are always named: a dispensing optician
// reading only about digits would conclude their own number is wrong.
const GOC_NUMBER_FORMAT =
  'two digits or one to two letters, then a hyphen and four to six digits'

export const GOC_NUMBER_HELP = `The format is ${GOC_NUMBER_FORMAT}. Printed on your GOC certificate.`

export const GOC_NUMBER_ERROR = `That is not a GOC number we recognise. They are ${GOC_NUMBER_FORMAT} — check your certificate.`

export const gocNumberSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.string().regex(GOC_NUMBER_PATTERN, GOC_NUMBER_ERROR))
