import { defineConfig } from 'vitest/config'

// Only `tests/**/*.test.ts` is a test file, and that is also the set ProofSpec scans for
// proof sites. Helpers live beside them as plain `.ts` so the scan never sees them.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // Many tests build real git repositories, which passes the default five seconds on a machine
    // that is also running other suites.
    testTimeout: 30_000,
  },
})
