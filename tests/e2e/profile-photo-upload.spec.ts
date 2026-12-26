import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { Client } from 'pg'
import sharp from 'sharp'

import {
  MULTI_FACE_PHOTO,
  NO_FACE_PHOTO,
  SINGLE_FACE_PHOTO,
  photoFixturePath,
} from '../fixtures/photos'

// Every assertion below that waits on an upload is waiting on a server that
// may be running face detection. With PHOTO_CHECK_MOCK=false the first upload
// in a fresh process pays to load the ~6MB SSD-MobileNet-v1 weights, and
// tfjs-node inference is CPU-bound on the same thread that serves every other
// request — so with workers in parallel a round trip queued behind that load
// runs well past Playwright's 5s default. Under the mocked default these
// resolve immediately and the longer ceiling costs nothing.
const expectUpload = expect.configure({ timeout: 30_000 })

// A single assertion here can spend 30s waiting, which does not fit inside
// Playwright's 30s default budget for a whole test that also signs a
// Practitioner up first.
test.describe.configure({ timeout: 120_000 })

const DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://postgres:postgres@localhost:54322/postgres'

const createdEmails: Array<string> = []

test.afterEach(async () => {
  if (createdEmails.length === 0) return
  const client = new Client({ connectionString: DATABASE_URL })
  await client.connect()
  try {
    await client.query(
      'delete from public.practitioners where email = any($1::text[])',
      [createdEmails],
    )
  } finally {
    await client.end()
    createdEmails.length = 0
  }
})

async function signupCheckoutAndFillRequired(
  page: Page,
): Promise<{ suffix: string; slug: string; practiceName: string }> {
  await page.goto('/signup')
  await page
    .locator('[data-testid="signup-form"][data-hydrated="true"]')
    .waitFor()

  // Not the clock: parallel tests start in the same millisecond.
  const suffix = String(Math.floor(Math.random() * 1e6)).padStart(6, '0')
  const gocNumber = `99-${suffix}`
  const email = `slice9-${suffix}@example.co.uk`

  await page.getByTestId('signup-full-name').fill('Photo Optician')
  await page.getByTestId('signup-goc-number').fill(gocNumber)
  await page.getByTestId('signup-email').fill(email)
  await page.getByTestId('signup-submit').click()

  await expect(page.getByTestId('signup-verified')).toBeVisible()
  await page.getByTestId('signup-continue-to-payment').click()

  await page.waitForURL(/\/practitioner\/profile-editor$/)
  await page
    .locator('[data-testid="profile-editor"][data-hydrated="true"]')
    .waitFor()

  const practiceName = `Photo Practice ${suffix}`
  await page.getByTestId('profile-practice-name').fill(practiceName)
  await page.getByTestId('profile-address-line1').fill('1 Photo Way')
  await page.getByTestId('profile-postcode').fill('EC2V 6AA')
  await page.getByTestId('profile-town').fill('London')
  await page
    .getByTestId('profile-booking-link')
    .fill('https://photo.example/book')
  await page.getByTestId('profile-hours-monday').fill('9:00-17:30')

  createdEmails.push(email)
  return {
    suffix,
    slug: `photo-practice-${suffix}`,
    practiceName,
  }
}

test('uploading a valid photo previews it and shows it on the public profile', async ({
  page,
}) => {
  await signupCheckoutAndFillRequired(page)

  await page
    .getByTestId('profile-photo-input')
    .setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))

  await expectUpload(page.getByTestId('profile-photo-preview')).toBeVisible()

  await page.getByTestId('profile-save').click()
  await expectUpload(page.getByTestId('profile-saved-visible')).toBeVisible()

  // The editor no longer carries a short_id; the dashboard is where a
  // Practitioner is handed the public URL of their own listing.
  await page.goto('/dashboard')
  await page.getByTestId('dashboard-public-profile-link').click()
  await expect(page.getByTestId('profile-photo')).toBeVisible()
})

test('removing a photo and saving takes it off the profile', async ({
  page,
}) => {
  await signupCheckoutAndFillRequired(page)
  await page
    .getByTestId('profile-photo-input')
    .setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))
  await expectUpload(page.getByTestId('profile-photo-preview')).toBeVisible()

  await page.getByTestId('profile-photo-remove').click()
  await page.getByTestId('profile-save').click()
  await expectUpload(page.getByTestId('profile-saved-visible')).toBeVisible()

  await page.reload()
  await page
    .locator('[data-testid="profile-editor"][data-hydrated="true"]')
    .waitFor()
  await expect(page.getByTestId('profile-photo-preview')).toHaveCount(0)
})

test('a photo uploaded after a removal is kept by the save', async ({
  page,
}) => {
  await signupCheckoutAndFillRequired(page)
  const input = page.getByTestId('profile-photo-input')
  const preview = page.getByTestId('profile-photo-preview')
  await input.setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))
  await expectUpload(preview).toBeVisible()

  await page.getByTestId('profile-photo-remove').click()
  await expect(preview).toHaveCount(0)
  await input.setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))
  await expectUpload(preview).toBeVisible()
  await page.getByTestId('profile-save').click()
  await expectUpload(page.getByTestId('profile-saved-visible')).toBeVisible()

  await page.reload()
  await expect(preview).toBeVisible()
})

test('a no-face photo shows the no-face error and does not preview', async ({
  page,
}) => {
  await signupCheckoutAndFillRequired(page)

  await page
    .getByTestId('profile-photo-input')
    .setInputFiles(photoFixturePath(NO_FACE_PHOTO))

  const error = page.getByTestId('profile-photo-error')
  await expectUpload(error).toBeVisible()
  await expectUpload(error).toHaveAttribute('data-outcome', 'no-face')
  await expect(page.getByTestId('profile-photo-preview')).toHaveCount(0)
})

test('a multi-face photo shows the multi-face error', async ({ page }) => {
  await signupCheckoutAndFillRequired(page)

  await page
    .getByTestId('profile-photo-input')
    .setInputFiles(photoFixturePath(MULTI_FACE_PHOTO))

  const error = page.getByTestId('profile-photo-error')
  await expectUpload(error).toBeVisible()
  await expectUpload(error).toHaveAttribute('data-outcome', 'multi-face')
})

for (const { name, width, height, orientation, shrunk } of [
  // What a 12-megapixel phone camera takes. A portrait is stored sideways with
  // a note to turn it.
  {
    name: 'a full-size phone photo',
    width: 4032,
    height: 3024,
    orientation: 6,
    shrunk: [1500, 2000],
  },
  // As a PNG this is over the size cap, though not over the dimension limit.
  {
    name: 'a photo over the size cap',
    width: 3000,
    height: 3000,
    orientation: 1,
    shrunk: [2000, 2000],
  },
  // Shrinking the long side to 2000 would leave the short side under 400.
  {
    name: 'a very wide photo',
    width: 4001,
    height: 799,
    orientation: 1,
    shrunk: [2003, 400],
  },
]) {
  test(`${name} is shrunk and accepted`, async ({ page }) => {
    await signupCheckoutAndFillRequired(page)

    await page.getByTestId('profile-photo-input').setInputFiles({
      name: 'phone.png',
      mimeType: 'image/png',
      buffer: await sharp(photoFixturePath(SINGLE_FACE_PHOTO))
        .resize(width, height, { fit: 'contain' })
        .withMetadata({ orientation })
        .png()
        .toBuffer(),
    })

    const preview = page.getByTestId('profile-photo-preview')
    await expectUpload(preview).toBeVisible()
    expect(
      await preview.evaluate((img: HTMLImageElement) => [
        img.naturalWidth,
        img.naturalHeight,
      ]),
    ).toEqual(shrunk)
  })
}

test('a failed upload does not blame the photo', async ({ page }) => {
  await signupCheckoutAndFillRequired(page)
  await page.route('**/_serverFn/**', (route) => route.abort())

  await page
    .getByTestId('profile-photo-input')
    .setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))

  const error = page.getByTestId('profile-photo-error')
  await expectUpload(error).toHaveAttribute('data-outcome', 'unknown')
  await expect(error).toContainText('Please try again')
  await expect(error).not.toContainText('Nothing was saved')
})

test('an upload blocked by the rate limit says to wait', async ({ page }) => {
  await signupCheckoutAndFillRequired(page)
  await page.route('**/_serverFn/**', (route) =>
    route.fulfill({
      status: 429,
      json: { error: { code: '429', message: 'Too Many Requests' } },
    }),
  )

  await page
    .getByTestId('profile-photo-input')
    .setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))

  await expectUpload(page.getByTestId('profile-photo-error')).toContainText(
    'wait 10 minutes',
  )
})

test('a stored photo survives a save when the upload answer was lost', async ({
  page,
}) => {
  await signupCheckoutAndFillRequired(page)
  const input = page.getByTestId('profile-photo-input')
  const preview = page.getByTestId('profile-photo-preview')
  const save = page.getByTestId('profile-save')
  const saved = page.getByTestId('profile-saved-visible')

  // Start from a saved removal: its flag must not outlive the save.
  await input.setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))
  await expectUpload(preview).toBeVisible()
  await page.getByTestId('profile-photo-remove').click()
  await save.click()
  await expectUpload(saved).toBeVisible()

  await page.route('**/_serverFn/**', async (route) => {
    // The reload after a save is a GET, and is not the answer to lose.
    if (route.request().method() !== 'POST') return route.continue()
    await route.fetch()
    await route.abort()
  })
  await input.setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))
  await expectUpload(page.getByTestId('profile-photo-error')).toHaveAttribute(
    'data-outcome',
    'unknown',
  )
  await page.unroute('**/_serverFn/**')

  await save.click()
  await expectUpload(saved).toBeVisible()

  await page.reload()
  await expect(preview).toBeVisible()
})

// Run side by side, a save that removes the old photo can delete the new one.
test('a save and an upload wait for each other', async ({ page }) => {
  await signupCheckoutAndFillRequired(page)
  const input = page.getByTestId('profile-photo-input')
  const save = page.getByTestId('profile-save')
  const remove = page.getByTestId('profile-photo-remove')
  let release = () => {}
  const hold = () => {
    const released = new Promise<void>((resolve) => (release = resolve))
    return page.route(
      '**/_serverFn/**',
      async (route) => {
        await released
        await route.continue()
      },
      { times: 1 },
    )
  }

  await input.setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))
  await expectUpload(remove).toBeEnabled()

  await hold()
  await input.setInputFiles(photoFixturePath(SINGLE_FACE_PHOTO))
  await expect(page.getByTestId('profile-photo-uploading')).toBeVisible()
  await expect(save).toBeDisabled()
  await expect(remove).toBeDisabled()
  release()
  await expectUpload(remove).toBeEnabled()

  await hold()
  await save.click()
  await expect(save).toHaveText('Saving…')
  await expect(input).toBeDisabled()
  await expect(remove).toBeDisabled()
  release()
  await expectUpload(page.getByTestId('profile-saved-visible')).toBeVisible()
  await expect(input).toBeEnabled()
})

test('a gif upload shows unsupported-type before hitting the server', async ({
  page,
}) => {
  await signupCheckoutAndFillRequired(page)

  await page.getByTestId('profile-photo-input').setInputFiles({
    name: 'animated.gif',
    mimeType: 'image/gif',
    buffer: Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
  })

  const error = page.getByTestId('profile-photo-error')
  await expect(error).toBeVisible()
  await expect(error).toHaveAttribute('data-outcome', 'unsupported-type')
})

test('saving without uploading a photo still flips the listing visible (AC #4)', async ({
  page,
}) => {
  await signupCheckoutAndFillRequired(page)

  await page.getByTestId('profile-save').click()
  await expect(page.getByTestId('profile-saved-visible')).toBeVisible()
})
