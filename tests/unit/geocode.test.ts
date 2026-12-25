import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  LocationNotFoundError,
  PlaceNotFoundError,
  PostcodeNotFoundError,
  geocodeLocation,
  geocodePlace,
  geocodePostcode,
} from '../../src/server/geocode'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function place(
  code: string,
  name: string,
  localType: string,
  county: string | null,
  outcode: string,
  metresAcross = 1000,
) {
  return {
    code,
    name_1: name,
    name_2: null as string | null,
    name_2_lang: null as string | null,
    local_type: localType,
    outcode,
    county_unitary: county,
    district_borough: null as string | null,
    region: 'England',
    min_eastings: 0,
    max_eastings: metresAcross,
    min_northings: 0,
    max_northings: metresAcross,
    longitude: -1,
    latitude: 52,
  }
}

function mockPlaces(result: Array<ReturnType<typeof place>>) {
  vi.mocked(fetch).mockResolvedValueOnce(jsonResponse({ status: 200, result }))
}

// Trimmed from the live postcodes.io answers, in the order it gives them.
const NEWPORT = [
  place('essex', 'Newport', 'Village', 'Essex', 'CB11'),
  place('telford', 'Newport', 'Town', 'Telford and Wrekin', 'TF10'),
  {
    ...place(
      'pembs',
      'Trefdraeth',
      'Town',
      'Sir Benfro - Pembrokeshire',
      'SA42',
    ),
    name_2: 'Newport',
    name_2_lang: 'eng',
  },
  {
    ...place('wales', 'Casnewydd', 'City', 'Casnewydd - Newport', 'NP20'),
    name_2: 'Newport',
    name_2_lang: 'eng',
    region: 'Wales',
    longitude: -2.9967,
    latitude: 51.5879,
  },
  place('pagnell', 'Newport Pagnell', 'Town', 'Milton Keynes', 'MK16'),
]

const RICHMOND = [
  place('yorks', 'Richmond', 'Town', 'North Yorkshire', 'DL10'),
  {
    ...place('sheffield', 'Richmond', 'Suburban Area', null, 'S13'),
    district_borough: 'Sheffield',
  },
  place('hill', 'Richmond Hill', 'Suburban Area', 'Norfolk', 'NR1'),
  {
    ...place(
      'london',
      'Richmond upon Thames',
      'Other Settlement',
      'Greater London',
      'TW9',
    ),
    latitude: 51.4613,
  },
]

describe('geocodePostcode', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns longitude/latitude for a 200 response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: { postcode: 'EC2V 6AA', longitude: -0.0921, latitude: 51.5144 },
      }),
    )

    const point = await geocodePostcode('ec2v6aa')

    expect(point).toEqual({
      label: 'EC2V 6AA',
      longitude: -0.0921,
      latitude: 51.5144,
    })
    expect(fetch).toHaveBeenCalledWith(
      'https://api.postcodes.io/postcodes/EC2V%206AA',
      expect.any(Object),
    )
  })

  it('throws PostcodeNotFoundError on 404', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 404, error: 'Postcode not found' }, 404),
    )

    await expect(geocodePostcode('ZZ1 1ZZ')).rejects.toBeInstanceOf(
      PostcodeNotFoundError,
    )
  })

  it('PostcodeNotFoundError is a LocationNotFoundError', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 404, error: 'Postcode not found' }, 404),
    )

    await expect(geocodePostcode('ZZ1 1ZZ')).rejects.toBeInstanceOf(
      LocationNotFoundError,
    )
  })

  it('throws a generic Error on 5xx', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 500, error: 'boom' }, 500),
    )

    await expect(geocodePostcode('EC2V 6AA')).rejects.toThrow(/postcodes\.io/i)
  })

  it('normalises whitespace and case before requesting', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: { postcode: 'EC2V 6AA', longitude: -0.09, latitude: 51.51 },
      }),
    )

    await geocodePostcode('  ec2v 6aa  ')

    expect(fetch).toHaveBeenCalledWith(
      'https://api.postcodes.io/postcodes/EC2V%206AA',
      expect.any(Object),
    )
  })
})

describe('geocodePlace', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns the first result for a single-word city', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: [
          { name_1: 'Norwich', longitude: 1.2933, latitude: 52.6289 },
          { name_1: 'Norwich Road', longitude: 0.99, latitude: 52.3 },
        ],
      }),
    )

    const point = await geocodePlace('Norwich')

    expect(point).toMatchObject({
      label: 'Norwich',
      longitude: 1.2933,
      latitude: 52.6289,
    })
    expect(fetch).toHaveBeenCalledWith(
      'https://api.postcodes.io/places?q=Norwich&limit=100',
      expect.any(Object),
    )
  })

  it('handles multi-word place names by URL-encoding the query', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: [
          {
            name_1: 'Stratford-upon-Avon',
            longitude: -1.7064,
            latitude: 52.1927,
          },
        ],
      }),
    )

    const point = await geocodePlace('  stratford upon avon ')

    expect(point.label).toBe('Stratford-upon-Avon')
    expect(fetch).toHaveBeenCalledWith(
      'https://api.postcodes.io/places?q=stratford%20upon%20avon&limit=100',
      expect.any(Object),
    )
  })

  it('prefers the Welsh city of Newport over the English villages', async () => {
    mockPlaces(NEWPORT)

    const point = await geocodePlace('Newport')

    expect(point).toMatchObject({
      label: 'Newport, Wales',
      longitude: -2.9967,
      latitude: 51.5879,
    })
    expect(point.otherPlaces).toEqual([
      { code: 'telford', label: 'Newport, Telford and Wrekin (TF10)' },
      { code: 'pembs', label: 'Newport, Pembrokeshire (SA42)' },
      { code: 'pagnell', label: 'Newport Pagnell, Milton Keynes (MK16)' },
      { code: 'essex', label: 'Newport, Essex (CB11)' },
    ])
  })

  it('offers the London Richmond beside the Yorkshire one', async () => {
    mockPlaces(RICHMOND)

    const point = await geocodePlace('richmond')

    expect(point.label).toBe('Richmond, North Yorkshire')
    expect(point.otherPlaces?.[0]).toEqual({
      code: 'london',
      label: 'Richmond upon Thames, Greater London (TW9)',
    })
  })

  it('uses the place the person picked, and offers the default one back', async () => {
    mockPlaces(RICHMOND)

    const point = await geocodePlace('Richmond', 'london')

    expect(point.label).toBe('Richmond upon Thames, Greater London')
    expect(point.latitude).toBe(51.4613)
    expect(point.otherPlaces?.[0].code).toBe('yorks')
  })

  it('falls back to the best match when the picked place is not among them', async () => {
    mockPlaces(RICHMOND)

    const point = await geocodePlace('Richmond', 'gone')

    expect(point.label).toBe('Richmond, North Yorkshire')
  })

  it('offers at most five other places', async () => {
    mockPlaces(
      Array.from({ length: 9 }, (_, i) =>
        place(`k${i}`, 'Kingston', 'Village', 'Devon', 'TQ7'),
      ),
    )

    expect((await geocodePlace('Kingston')).otherPlaces).toHaveLength(5)
  })

  it('ranks a town that only contains the search below any that start with it', async () => {
    mockPlaces([
      place('sutton', 'Sutton', 'Other Settlement', 'Greater London', 'SM1'),
      place('long', 'Long Sutton', 'Town', 'Lincolnshire', 'PE12'),
      place('ashfield', 'Sutton in Ashfield', 'Town', 'Notts', 'NG17'),
    ])

    const point = await geocodePlace('Sutton')

    expect(point.label).toBe('Sutton in Ashfield, Notts')
    expect(point.otherPlaces?.map((p) => p.code)).toEqual(['sutton', 'long'])
  })

  it('keeps the English name when the Welsh one is listed second', async () => {
    mockPlaces([
      {
        ...place('cardiff', 'Cardiff', 'City', 'Caerdydd - Cardiff', 'CF10'),
        name_2: 'Caerdydd',
        name_2_lang: 'cym',
        region: 'Wales',
      },
    ])

    expect((await geocodePlace('Cardiff')).label).toBe('Cardiff, Wales')
  })

  it('adds the outcode when two matches would read the same', async () => {
    const hayes = [
      place('west', 'Hayes', 'Other Settlement', 'Greater London', 'UB3', 5000),
      place('south', 'Hayes', 'Other Settlement', 'Greater London', 'BR2'),
    ]
    mockPlaces(hayes)
    expect((await geocodePlace('Hayes')).label).toBe(
      'Hayes, Greater London (UB3)',
    )

    mockPlaces(hayes)
    expect((await geocodePlace('Hayes', 'south')).label).toBe(
      'Hayes, Greater London (BR2)',
    )
  })

  it('prefers the larger of two towns with one name', async () => {
    mockPlaces([
      place('aberdeen', 'Blackburn', 'Town', 'Aberdeenshire', 'AB21', 1500),
      place('lancs', 'Blackburn', 'Town', 'Lancashire', 'BB1', 8000),
    ])

    expect((await geocodePlace('Blackburn')).label).toBe(
      'Blackburn, Lancashire',
    )
  })

  it.each([
    ['Bristol', 'City of Bristol', 'South West', 'Bristol, South West'],
    ['London', 'Greater London', 'London', 'London'],
    ['Lincoln', 'Lincolnshire', 'East Midlands', 'Lincoln, Lincolnshire'],
    ['St Helens', 'St. Helens', 'North West', 'St Helens, North West'],
    [
      'Bournemouth',
      'Bournemouth, Christchurch and Poole',
      'South West',
      'Bournemouth, South West',
    ],
  ])(
    'labels %s in %s without repeating it',
    async (name, county, region, label) => {
      mockPlaces([{ ...place('x', name, 'City', county, 'AA1'), region }])

      expect((await geocodePlace(name)).label).toBe(label)
    },
  )

  it('still finds a city by the end of its name', async () => {
    mockPlaces([
      place('bridge', 'Hull Bridge', 'Village', 'East Riding', 'HU17'),
      place('hull', 'Kingston upon Hull', 'City', 'Kingston upon Hull', 'HU1'),
    ])

    expect((await geocodePlace('Hull')).label).toMatch(/^Kingston upon Hull/)
  })

  it('ignores punctuation when comparing names', async () => {
    mockPlaces([
      place('dorset', 'St Ives', 'Village', 'Dorset', 'BH24'),
      place('cornwall', 'St Ives', 'Town', 'Cornwall', 'TR26'),
    ])

    expect((await geocodePlace('st. ives')).label).toBe('St Ives, Cornwall')
  })

  it('throws PlaceNotFoundError when result is empty', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 200, result: [] }),
    )

    await expect(geocodePlace('Atlantisburg')).rejects.toBeInstanceOf(
      PlaceNotFoundError,
    )
  })

  it('PlaceNotFoundError is a LocationNotFoundError', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 200, result: [] }),
    )

    await expect(geocodePlace('Atlantisburg')).rejects.toBeInstanceOf(
      LocationNotFoundError,
    )
  })

  it('throws PlaceNotFoundError when the API returns null result', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 200, result: null }),
    )

    await expect(geocodePlace('???')).rejects.toBeInstanceOf(PlaceNotFoundError)
  })

  it('throws a generic Error on a non-200 HTTP response', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 500, error: 'boom' }, 500),
    )

    await expect(geocodePlace('Norwich')).rejects.toThrow(/postcodes\.io/i)
  })

  it('rejects an empty input without calling fetch', async () => {
    await expect(geocodePlace('   ')).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('geocodeLocation', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('routes a full UK postcode to the postcodes endpoint', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: { postcode: 'EC2V 6AA', longitude: -0.0921, latitude: 51.5144 },
      }),
    )

    await geocodeLocation('ec2v 6aa')

    expect(fetch).toHaveBeenCalledWith(
      'https://api.postcodes.io/postcodes/EC2V%206AA',
      expect.any(Object),
    )
  })

  it.each(['SW1A', ' ec2v ', 'M1'])(
    'routes the partial postcode %j to the outcodes endpoint',
    async (raw) => {
      const outcode = raw.trim().toUpperCase()
      vi.mocked(fetch).mockResolvedValueOnce(
        jsonResponse({
          status: 200,
          result: { outcode, longitude: -0.1322, latitude: 51.5046 },
        }),
      )

      const point = await geocodeLocation(raw)

      expect(point).toEqual({
        label: outcode,
        longitude: -0.1322,
        latitude: 51.5046,
      })
      expect(fetch).toHaveBeenCalledWith(
        `https://api.postcodes.io/outcodes/${outcode}`,
        expect.any(Object),
      )
    },
  )

  it.each([
    ['W1', 'W1B'],
    ['WC2', 'WC2B'],
    ['sw1', 'SW1A'],
    ['EC4', 'EC4A'],
    ['W10', 'W10'],
  ])('looks %s up as %s, and calls it what was typed', async (raw, listed) => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: { outcode: listed, longitude: -0.14, latitude: 51.51 },
      }),
    )

    expect((await geocodeLocation(raw)).label).toBe(raw.toUpperCase())
    expect(fetch).toHaveBeenCalledWith(
      `https://api.postcodes.io/outcodes/${listed}`,
      expect.any(Object),
    )
  })

  it('says an unknown partial postcode was not found', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 404, error: 'Outcode not found' }, 404),
    )

    await expect(geocodeLocation('ZZ9')).rejects.toBeInstanceOf(
      PostcodeNotFoundError,
    )
  })

  it('routes a city/town name to the places endpoint', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: [{ name_1: 'Norwich', longitude: 1.2933, latitude: 52.6289 }],
      }),
    )

    const point = await geocodeLocation('Norwich')

    expect(point).toMatchObject({
      label: 'Norwich',
      longitude: 1.2933,
      latitude: 52.6289,
    })
    expect(fetch).toHaveBeenCalledWith(
      'https://api.postcodes.io/places?q=Norwich&limit=100',
      expect.any(Object),
    )
  })

  it('routes a multi-word place name to the places endpoint', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        status: 200,
        result: [
          {
            name_1: 'Stratford-upon-Avon',
            longitude: -1.7064,
            latitude: 52.1927,
          },
        ],
      }),
    )

    await geocodeLocation('stratford upon avon')

    expect(vi.mocked(fetch).mock.calls[0][0]).toMatch(/\/places\?q=/)
  })

  it('surfaces PostcodeNotFoundError for an unknown postcode', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 404, error: 'Postcode not found' }, 404),
    )

    await expect(geocodeLocation('ZZ1 1ZZ')).rejects.toBeInstanceOf(
      PostcodeNotFoundError,
    )
  })

  it('surfaces PlaceNotFoundError for an unresolvable city name', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ status: 200, result: [] }),
    )

    await expect(geocodeLocation('Atlantisburg')).rejects.toBeInstanceOf(
      PlaceNotFoundError,
    )
  })
})
