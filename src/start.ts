import { createStart } from '@tanstack/react-start'

import { fetchServerFn } from './too-many-requests'

export const startInstance = createStart(() => ({
  serverFns: { fetch: fetchServerFn },
}))
