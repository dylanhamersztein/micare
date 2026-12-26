// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { Route } from '../../src/routes/login'
import { requestMagicLink } from '../../src/server/auth'
import { renderWithRouter } from './support/router'

// createServerFn handlers cannot run outside a request.
vi.mock('../../src/server/auth', () => ({ requestMagicLink: vi.fn() }))

async function submit(email: string) {
  vi.spyOn(Route, 'useSearch').mockReturnValue({})
  const LoginPage = Route.options.component!
  await renderWithRouter(<LoginPage />)
  fireEvent.change(screen.getByTestId('login-email'), {
    target: { value: email },
  })
  fireEvent.submit(screen.getByTestId('login-form'))
}

it('does not call the email invalid when the link could not be sent', async () => {
  // Supabase refuses a second email to one person within 60 seconds.
  vi.mocked(requestMagicLink).mockRejectedValue(new Error('rate limited'))
  await submit('jane@example.co.uk')

  expect((await screen.findByTestId('login-failed')).textContent).toMatch(
    /could not send your link.*check the address.*wait a minute/i,
  )
  expect(
    screen.getByTestId('login-email').getAttribute('aria-invalid'),
  ).not.toBe('true')
})

it('says so on the field when the email is invalid, and sends nothing', async () => {
  vi.mocked(requestMagicLink).mockClear()
  // The browser's own check lets an address without a dot through.
  await submit('jane@example')

  expect(await screen.findByTestId('login-invalid')).toBeTruthy()
  expect(screen.getByTestId('login-email').getAttribute('aria-invalid')).toBe(
    'true',
  )
  expect(requestMagicLink).not.toHaveBeenCalled()
})
