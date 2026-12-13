# Browser demo

The demo uses the public Handles API through `KoraLabsProvider`; no API key or `.env` file is required. Build the SDK first (`npm run build` in the repository root), then install the demo dependencies and run the demo using its package scripts. Never put Demeter keys or Blockfrost project IDs in browser code or webpack configuration.

## Local browser test

From the repository root, run `npm run build`, then `cd demo && npm ci && npx playwright install chromium && npm run test:e2e`. The test starts and stops a local demo server and makes real, unauthenticated requests to the mainnet public Handles API for `$handle`; it requires network access and that handle's personalized data. It also checks outgoing requests and served scripts for test credential values. Run it locally, not in GitHub Actions.
