// Thin HTTP wrapper around postcodes.io. The `search` deep module owns
// geocoding as an internal collaborator — tests mock this module at the
// `fetch` boundary, never the function itself.
//
// Two resolution paths share a single output shape so callers don't need to
// branch: `geocodePostcode` for full or partial UK postcodes, `geocodePlace`
// for city/town names. `geocodeLocation` is the dispatcher used by
// `searchPractitioners`.

import { formatUkPostcode, isFullUkPostcode, isUkOutcode } from '../uk-postcode'
import type { OtherPlace } from '../search-input'

export type GeocodedLocation = {
  label: string
  longitude: number
  latitude: number
  otherPlaces?: Array<OtherPlace>
}

export class LocationNotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LocationNotFoundError'
  }
}

export class PostcodeNotFoundError extends LocationNotFoundError {
  constructor(postcode: string) {
    super(`Postcode not found: ${postcode}`)
    this.name = 'PostcodeNotFoundError'
  }
}

export class PlaceNotFoundError extends LocationNotFoundError {
  constructor(place: string) {
    super(`Place not found: ${place}`)
    this.name = 'PlaceNotFoundError'
  }
}

export async function geocodePostcode(raw: string): Promise<GeocodedLocation> {
  const postcode = formatUkPostcode(raw)
  const endpoint = isUkOutcode(postcode) ? 'outcodes' : 'postcodes'
  // These London districts are only listed with a letter after them. B is the
  // central one for W1 (W1A is a sorting office further east) and the WCs.
  const lookup = /^(W1|SW1|EC[1-4]|WC[12])$/.test(postcode)
    ? postcode + (postcode.startsWith('W') ? 'B' : 'A')
    : postcode
  const url = `https://api.postcodes.io/${endpoint}/${encodeURIComponent(lookup)}`

  const response = await fetch(url, {
    headers: { accept: 'application/json' },
  })

  if (response.status === 404) {
    throw new PostcodeNotFoundError(postcode)
  }

  if (!response.ok) {
    throw new Error(
      `postcodes.io request failed (${response.status} ${response.statusText})`,
    )
  }

  const body = (await response.json()) as {
    result?: { postcode?: string; longitude?: number; latitude?: number }
  }

  if (
    !body.result ||
    typeof body.result.longitude !== 'number' ||
    typeof body.result.latitude !== 'number'
  ) {
    throw new Error('postcodes.io returned an unexpected payload')
  }

  return {
    label: body.result.postcode ?? postcode,
    longitude: body.result.longitude,
    latitude: body.result.latitude,
  }
}

type PlaceRow = {
  code: string
  name_1: string
  name_2: string | null
  name_2_lang: string | null
  local_type: string
  outcode: string
  county_unitary: string | null
  district_borough: string | null
  region: string
  min_eastings: number
  max_eastings: number
  min_northings: number
  max_northings: number
  longitude?: number
  latitude?: number
}

const MAX_OTHER_PLACES = 5

// Welsh rows carry both languages: name_1 "Casnewydd", name_2 "Newport", in
// "Casnewydd - Newport".
function placeLabel(place: PlaceRow): string {
  const name = (place.name_2_lang === 'eng' && place.name_2) || place.name_1
  const county = (place.county_unitary ?? place.district_borough)
    ?.split(' - ')
    .at(-1)
  // Whole words, so "Bristol, City of Bristol" is a repeat and "Lincoln,
  // Lincolnshire" is not.
  const area = [county, place.region].find(
    (candidate) =>
      candidate && !` ${candidate.replace(/[.,]/g, '')} `.includes(` ${name} `),
  )
  return [name, area].filter(Boolean).join(', ')
}

function comparableName(name: string): string {
  return name
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

// Lower is likelier. A city wins wherever the search falls in its name ("Hull"
// is listed as "Kingston upon Hull"); anything else has to start with it, or
// "Sutton" would mean Long Sutton.
function placeRank(place: PlaceRow, query: string): number {
  if (place.local_type === 'City') return 0
  const startsWithQuery = [place.name_1, place.name_2 ?? ''].some((name) =>
    comparableName(name).startsWith(comparableName(query)),
  )
  if (!startsWithQuery) return 4
  if (place.local_type === 'Town') return 1
  // How the data lists London's own towns, such as Richmond upon Thames.
  if (place.local_type === 'Other Settlement') return 2
  return 3
}

function placeArea(place: PlaceRow): number {
  return (
    (place.max_eastings - place.min_eastings) *
    (place.max_northings - place.min_northings)
  )
}

export async function geocodePlace(
  raw: string,
  placeCode?: string,
): Promise<GeocodedLocation> {
  const query = raw.trim()
  if (!query) {
    throw new Error('geocodePlace requires a non-empty query')
  }

  // 100 is the most postcodes.io returns; its default of 10 can miss the city.
  const url = `https://api.postcodes.io/places?q=${encodeURIComponent(query)}&limit=100`

  const response = await fetch(url, {
    headers: { accept: 'application/json' },
  })

  if (!response.ok) {
    throw new Error(
      `postcodes.io request failed (${response.status} ${response.statusText})`,
    )
  }

  const body = (await response.json()) as { result?: Array<PlaceRow> | null }
  // Size settles equal ranks: postcodes.io lists the Aberdeenshire Blackburn
  // ahead of the Lancashire one.
  const places = (body.result ?? []).sort(
    (a, b) =>
      placeRank(a, query) - placeRank(b, query) || placeArea(b) - placeArea(a),
  )
  const chosen =
    places.find((place) => place.code === placeCode) ?? places.at(0)

  if (
    !chosen ||
    typeof chosen.longitude !== 'number' ||
    typeof chosen.latitude !== 'number'
  ) {
    throw new PlaceNotFoundError(query)
  }

  // The outcode tells apart two places with one name in one county, such as the
  // two Hayes in Greater London.
  const labelWithOutcode = (place: PlaceRow) =>
    `${placeLabel(place)} (${place.outcode})`
  const others = places.filter((place) => place !== chosen)
  const label = placeLabel(chosen)

  return {
    label: others.some((place) => placeLabel(place) === label)
      ? labelWithOutcode(chosen)
      : label,
    longitude: chosen.longitude,
    latitude: chosen.latitude,
    otherPlaces: others.slice(0, MAX_OTHER_PLACES).map((place) => ({
      code: place.code,
      label: labelWithOutcode(place),
    })),
  }
}

export async function geocodeLocation(
  raw: string,
  placeCode?: string,
): Promise<GeocodedLocation> {
  return isFullUkPostcode(raw) || isUkOutcode(raw)
    ? geocodePostcode(raw)
    : geocodePlace(raw, placeCode)
}
