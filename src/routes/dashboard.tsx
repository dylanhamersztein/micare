import {
  Link,
  createFileRoute,
  redirect,
  useRouter,
} from '@tanstack/react-router'
import { useEffect, useState } from 'react'

import {
  Alert,
  Button,
  buttonClasses,
  STANDALONE_LINK_CLASSES,
  StatusReadout,
  SubscriptionBadge,
  VerificationBadge,
} from '#/components'
import { openBillingPortal } from '../server/billing-portal'
import { loadDashboard } from '../server/dashboard'
import { signOut } from '../server/auth'
import { startSubscription } from '../server/start-subscription'
import { canStartSubscription, SUBSCRIPTION_NOTE } from '../subscription-status'
import { TooManyRequestsError } from '../too-many-requests'

export const Route = createFileRoute('/dashboard')({
  loader: async () => {
    const result = await loadDashboard()
    if (result.kind === 'unauthenticated') {
      throw redirect({ to: '/login' })
    }
    return result.data
  },
  component: DashboardPage,
})

/** Day-first and two-digit, the form a UK reader reads a record date in. */
const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})

/** Grouped, because 1,284 click-throughs is a number and 1284 is a string. */
const COUNT_FORMAT = new Intl.NumberFormat('en-GB')

const NOT_VERIFIED = {
  title: 'We could not confirm your GOC registration',
  message:
    'We check the register again before taking a payment, and this time it did not confirm your registration. Nothing has been charged. This can happen when the register is not answering, or when your name or registration there has changed.',
}

const START_FAILED = {
  title: 'We could not start payment',
  message: 'That is a problem on our side. Please try again in a moment.',
}

const BILLING_FAILED = {
  title: 'We could not open billing',
  message: 'That is a problem on our side. Please try again in a moment.',
}

const SIGN_OUT_FAILED = {
  title: 'We could not sign you out',
  message: 'You are still signed in. Please try again in a moment.',
}

type Problem = { title: string; message: string }

function problemFrom(error: unknown, failed: Problem): Problem {
  return error instanceof TooManyRequestsError
    ? { title: failed.title, message: error.message }
    : failed
}

function formatDate(iso: string): string {
  return DATE_FORMAT.format(new Date(iso))
}

function DashboardPage() {
  const data = Route.useLoaderData()
  const router = useRouter()
  const [billingBusy, setBillingBusy] = useState(false)
  const [startBusy, setStartBusy] = useState(false)
  const [billingProblem, setBillingProblem] = useState<Problem | null>(null)
  const [signOutProblem, setSignOutProblem] = useState<Problem | null>(null)
  // Signals to the e2e suite that the route has hydrated and its click
  // handlers are attached, mirroring the login/signup forms. Without this the
  // tests can click the SSR-rendered (but not-yet-interactive) buttons.
  const [hydrated, setHydrated] = useState(false)

  useEffect(() => {
    setHydrated(true)
  }, [])

  async function onSignOut() {
    setSignOutProblem(null)
    try {
      await signOut()
    } catch (error) {
      setSignOutProblem(problemFrom(error, SIGN_OUT_FAILED))
      return
    }
    // The shell reads the session in the root loader, which a client-side
    // navigation does not re-run — without this the header would keep offering
    // a dashboard the Practitioner has just signed out of.
    await router.invalidate()
    await router.navigate({ to: '/login' })
  }

  async function onManageBilling() {
    setBillingBusy(true)
    setBillingProblem(null)
    try {
      const result = await openBillingPortal()
      if (result.kind === 'ok') {
        window.location.href = result.url
        return
      }
      await router.navigate({ to: '/login' })
    } catch (error) {
      setBillingProblem(problemFrom(error, BILLING_FAILED))
    } finally {
      setBillingBusy(false)
    }
  }

  async function onStartSubscription() {
    setStartBusy(true)
    setBillingProblem(null)
    try {
      const result = await startSubscription()
      if (result.kind === 'ok') window.location.href = result.url
      else if (result.kind === 'not-verified') setBillingProblem(NOT_VERIFIED)
      else await router.navigate({ to: '/login' })
    } catch (error) {
      setBillingProblem(problemFrom(error, START_FAILED))
    } finally {
      // Even on the way to Stripe: the browser's Back button can restore this
      // page as it was, and a button left busy could not be pressed again.
      setStartBusy(false)
    }
  }

  // A record imported before checks began has no timestamp. The badge renders
  // its cadence instead of a blank where a date belongs, and the tile says so
  // in words rather than printing "Never".
  const lastVerifiedAt =
    data.lastVerifiedAt === null ? undefined : new Date(data.lastVerifiedAt)
  const lastCheckedNote =
    lastVerifiedAt === undefined
      ? 'Not checked yet'
      : `Last checked ${DATE_FORMAT.format(lastVerifiedAt)} · re-checked weekly`

  return (
    <main
      className="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6 sm:py-12"
      data-testid="dashboard"
      data-hydrated={hydrated ? 'true' : undefined}
    >
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-label font-bold tracking-caps text-text-muted uppercase">
            Your MiCare listing
          </p>
          <h1 className="mt-1.5 font-serif text-h1 font-medium tracking-tightest text-balance">
            {data.fullName}
          </h1>
        </div>
        <Button
          variant="ghost"
          onClick={onSignOut}
          data-testid="dashboard-sign-out"
        >
          Sign out
        </Button>
      </header>

      {signOutProblem && (
        <div className="mt-4">
          <Alert tone="error" title={signOutProblem.title}>
            {signOutProblem.message}
          </Alert>
        </div>
      )}

      <dl className="mt-8 grid grid-cols-[repeat(auto-fit,minmax(15rem,1fr))] gap-4">
        {/* The one number the subscription buys, and the only conversion
            signal MiCare holds. It takes the sand ground and the 48px figure;
            everything beside it stays on white and stays smaller. */}
        <StatusReadout
          label="Click-throughs"
          emphasis
          context={`This billing cycle · since ${formatDate(data.cycleStart)}`}
          figure={
            <span data-testid="dashboard-clickthrough-count">
              {COUNT_FORMAT.format(data.clickthroughCount)}
            </span>
          }
        />

        <StatusReadout
          label="Verification"
          context={
            <span data-testid="dashboard-last-verified-at">
              {lastCheckedNote}
            </span>
          }
        >
          <span data-testid="dashboard-verification-status">
            <VerificationBadge
              status={data.verificationStatus}
              variant="readout"
              lastCheckedAt={lastVerifiedAt}
            />
          </span>
        </StatusReadout>

        {/* `past_due` says so itself: the listing stays public for the whole
            of Stripe's dunning window (ADR-0004), and a Practitioner reading
            "Past due" cold assumes the opposite. */}
        <StatusReadout
          label="Subscription"
          context={SUBSCRIPTION_NOTE[data.subscriptionStatus]}
        >
          <span data-testid="dashboard-subscription-status">
            <SubscriptionBadge status={data.subscriptionStatus} />
          </span>
        </StatusReadout>
      </dl>

      <section className="mt-6 rounded-md border border-border bg-surface-raised p-5.5">
        <h2 className="text-label font-bold tracking-caps text-text-muted uppercase">
          Your listing and your billing
        </h2>
        {billingProblem && (
          <div className="mt-3">
            <Alert tone="error" title={billingProblem.title}>
              {billingProblem.message}
            </Alert>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-3">
          {canStartSubscription(data) && (
            <Button
              onClick={onStartSubscription}
              loading={startBusy}
              loadingLabel="Checking your registration…"
              data-testid="dashboard-start-subscription"
            >
              Start subscription
            </Button>
          )}
          {/* The action a returning Practitioner came back for (Story 32).
              Checkout hands them the editor once; from then on this is the
              only way in that does not involve remembering a URL. */}
          <Link
            to="/practitioner/profile-editor"
            className={buttonClasses({ variant: 'secondary' })}
            data-testid="dashboard-profile-editor-link"
          >
            Edit your profile
          </Link>
          <Link
            to={data.publicProfileUrl}
            className={STANDALONE_LINK_CLASSES}
            data-testid="dashboard-public-profile-link"
          >
            View your public profile
          </Link>
          <Button
            variant="secondary"
            onClick={onManageBilling}
            loading={billingBusy}
            loadingLabel="Opening…"
            data-testid="dashboard-billing-portal"
          >
            Manage billing
          </Button>
        </div>
      </section>
    </main>
  )
}
