// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { Route } from '../../src/routes/signup'
import { startCheckout } from '../../src/server/checkout'
import { renderWithRouter } from './support/router'

// createServerFn handlers cannot run outside a request.
vi.mock('../../src/server/signup', () => ({
  submitSignup: vi.fn().mockResolvedValue({ outcome: 'verified' }),
}))
vi.mock('../../src/server/checkout', () => ({ startCheckout: vi.fn() }))

it.each([
  ['email-taken', 'signup-email', 'signup-goc-number', /this email address/],
  ['goc-number-taken', 'signup-goc-number', 'signup-email', /this GOC number/],
] as const)(
  'on %s, goes back to the form and says so on %s',
  async (kind, takenField, otherField, message) => {
    vi.mocked(startCheckout).mockResolvedValue({ kind })
    const SignupPage = Route.options.component!
    await renderWithRouter(<SignupPage />)

    const fill = (testId: string, value: string) =>
      fireEvent.change(screen.getByTestId(testId), { target: { value } })
    fill('signup-full-name', 'Test Optician')
    fill('signup-goc-number', '99-000006')
    fill('signup-email', 'test@example.co.uk')
    fireEvent.click(screen.getByTestId('signup-submit'))
    fireEvent.click(await screen.findByTestId('signup-continue-to-payment'))

    expect((await screen.findByTestId('signup-invalid')).textContent).toMatch(
      message,
    )
    expect(screen.getByTestId(takenField).getAttribute('aria-invalid')).toBe(
      'true',
    )
    expect(
      screen.getByTestId(otherField).getAttribute('aria-invalid'),
    ).not.toBe('true')
  },
)
