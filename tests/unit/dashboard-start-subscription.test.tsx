// @vitest-environment jsdom
import { useLocation } from '@tanstack/react-router'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Route } from '../../src/routes/dashboard'
import { signOut } from '../../src/server/auth'
import { openBillingPortal } from '../../src/server/billing-portal'
import { startSubscription } from '../../src/server/start-subscription'
import { TooManyRequestsError } from '../../src/too-many-requests'
import type {
  SubscriptionStatus,
  VerificationStatus,
} from '../../src/visibility'
import { renderWithRouter } from './support/router'

// createServerFn handlers cannot run outside a request.
vi.mock('../../src/server/dashboard', () => ({ loadDashboard: vi.fn() }))
vi.mock('../../src/server/billing-portal', () => ({
  openBillingPortal: vi.fn(),
}))
vi.mock('../../src/server/auth', () => ({ signOut: vi.fn() }))
vi.mock('../../src/server/start-subscription', () => ({
  startSubscription: vi.fn(),
}))

afterEach(() => {
  vi.restoreAllMocks()
})

function CurrentPath() {
  return <span data-testid="path">{useLocation().pathname}</span>
}

async function renderDashboard(
  verificationStatus: VerificationStatus,
  subscriptionStatus: SubscriptionStatus,
) {
  vi.spyOn(Route, 'useLoaderData').mockReturnValue({
    fullName: 'Dana Board',
    verificationStatus,
    lastVerifiedAt: null,
    subscriptionStatus,
    clickthroughCount: 0,
    cycleStart: '2026-06-15T00:00:00.000Z',
    cycleEnd: '2026-07-15T00:00:00.000Z',
    publicProfileUrl: '/p/dash0001/dana-board',
  })
  const DashboardPage = Route.options.component!
  await renderWithRouter(
    <>
      <DashboardPage />
      <CurrentPath />
    </>,
  )
}

describe('Start subscription on the dashboard', () => {
  it.each(['incomplete', 'canceled'] as const)(
    'is offered to a verified Practitioner whose subscription is %s',
    async (status) => {
      await renderDashboard('verified', status)

      expect(screen.getByTestId('dashboard-start-subscription')).toBeTruthy()
    },
  )

  it.each([
    ['verified', 'active'],
    ['verified', 'past_due'],
    ['verified', 'unpaid'],
    ['pending', 'incomplete'],
    ['revoked', 'canceled'],
  ] as const)('is not offered to %s + %s', async (verification, status) => {
    await renderDashboard(verification, status)

    expect(screen.queryByTestId('dashboard-start-subscription')).toBeNull()
  })

  it('sends the Practitioner to the page the server answered with', async () => {
    vi.mocked(startSubscription).mockResolvedValue({ kind: 'ok', url: '#pay' })
    await renderDashboard('verified', 'canceled')

    fireEvent.click(screen.getByTestId('dashboard-start-subscription'))

    await waitFor(() => expect(window.location.hash).toBe('#pay'))
    // Back from Stripe can restore this page, so the button must not stay busy.
    await waitFor(() =>
      expect(
        screen
          .getByTestId('dashboard-start-subscription')
          .hasAttribute('disabled'),
      ).toBe(false),
    )
  })

  it('says so when the register does not confirm them', async () => {
    vi.mocked(startSubscription).mockResolvedValue({ kind: 'not-verified' })
    await renderDashboard('verified', 'canceled')

    fireEvent.click(screen.getByTestId('dashboard-start-subscription'))

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /could not confirm your GOC registration/,
    )
  })

  it('says so when payment could not be started, and can be pressed again', async () => {
    vi.mocked(startSubscription).mockRejectedValue(new Error('stripe is down'))
    await renderDashboard('verified', 'canceled')

    fireEvent.click(screen.getByTestId('dashboard-start-subscription'))

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /could not start payment/i,
    )
    expect(
      screen
        .getByTestId('dashboard-start-subscription')
        .hasAttribute('disabled'),
    ).toBe(false)
  })
})

describe('A dashboard action that does not go through', () => {
  const ACTIONS = [
    ['dashboard-sign-out', signOut, /could not sign you out/],
    ['dashboard-billing-portal', openBillingPortal, /could not open billing/],
    [
      'dashboard-start-subscription',
      startSubscription,
      /could not start payment/,
    ],
  ] as const

  it.each(ACTIONS)('%s says so', async (button, action, title) => {
    vi.mocked(action).mockRejectedValue(new Error('connection lost'))
    await renderDashboard('verified', 'canceled')

    fireEvent.click(screen.getByTestId(button))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(title)
    expect(alert.textContent).not.toMatch(/connection lost/)
  })

  it.each(ACTIONS)('%s says to wait when blocked', async (button, action) => {
    vi.mocked(action).mockRejectedValue(new TooManyRequestsError())
    await renderDashboard('verified', 'canceled')

    fireEvent.click(screen.getByTestId(button))

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /wait 10 minutes/,
    )
  })

  it('keeps them on the dashboard when sign-out fails', async () => {
    vi.mocked(signOut).mockRejectedValue(new Error('connection lost'))
    await renderDashboard('verified', 'canceled')

    fireEvent.click(screen.getByTestId('dashboard-sign-out'))

    await screen.findByRole('alert')
    // A move to /login would happen just after the alert.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByTestId('path').textContent).toBe('/')
  })
})
