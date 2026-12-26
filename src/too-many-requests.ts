export class TooManyRequestsError extends Error {
  constructor() {
    super(
      'Too many requests from your connection. Please wait 10 minutes and try again.',
    )
  }
}

// Vercel's firewall blocks a request before the app sees it (docs/runbook.md),
// so its 429 carries none of our errors. Named here, a form can say "wait"
// instead of blaming what was typed.
export const fetchServerFn: typeof fetch = async (input, init) => {
  const response = await fetch(input, init)
  if (response.status === 429) throw new TooManyRequestsError()
  return response
}
