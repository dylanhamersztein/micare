import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

// Vercel's firewall answers before the app does (docs/runbook.md), so the
// blocked request is faked here, in the JSON shape Vercel's edge errors use.
async function blockPosts(page: Page): Promise<void> {
  await page.route('**/_serverFn/**', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 429,
          json: { error: { code: '429', message: 'Too Many Requests' } },
        })
      : route.continue(),
  )
}

async function gotoHydrated(
  page: Page,
  path: string,
  form: string,
): Promise<void> {
  await blockPosts(page)
  await page.goto(path)
  await page.locator(`[data-testid="${form}"][data-hydrated="true"]`).waitFor()
}

test('a blocked sign-in says to wait, not that the email is invalid', async ({
  page,
}) => {
  await gotoHydrated(page, '/login', 'login-form')
  await page.getByTestId('login-email').fill('blocked@example.co.uk')
  await page.getByTestId('login-submit').click()

  await expect(page.getByTestId('login-blocked')).toContainText(
    'Too many requests',
  )
  await expect(page.getByTestId('login-email')).not.toHaveAttribute(
    'aria-invalid',
    'true',
  )
})

test('a blocked Notify-Me says to wait', async ({ page }) => {
  await gotoHydrated(page, '/search?q=EH1%201YZ&radius=5', 'notify-form')
  await page.getByTestId('notify-email').fill('blocked@example.co.uk')
  await page.getByTestId('notify-submit').click()

  await expect(page.getByTestId('notify-error')).toContainText(
    'Too many requests',
  )
})

test('a blocked signup keeps the form and does not promise a check', async ({
  page,
}) => {
  await gotoHydrated(page, '/signup', 'signup-form')
  await page.getByTestId('signup-full-name').fill('Test Optician')
  await page.getByTestId('signup-goc-number').fill('01-11111')
  await page.getByTestId('signup-email').fill('blocked@example.co.uk')
  await page.getByTestId('signup-submit').click()

  await expect(page.getByTestId('signup-invalid')).toContainText(
    'Too many requests',
  )
  await expect(page.getByTestId('signup-full-name')).toHaveValue(
    'Test Optician',
  )
  await expect(page.getByTestId('signup-pending')).toHaveCount(0)
})
