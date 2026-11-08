# Mobile design continuity

Before changing mobile UI designs, read `work/design/mobile-owner/DESIGN.md`.

- Continue from the canonical sources in `work/design/mobile-owner/`, and rebuild their combined preview. Do not substitute an older chat mockup or a reduced placeholder for an approved page.
- Preserve accepted designs unless the user requests a change. Record new decisions and update the saved preview in the same turn.
- The archive preserves prior proposals and their approval status. Archived carousel selections alone are not approval.
- These files are design prototypes with sample data. Changes to them do not implement or deploy the production app.

# Hosted verification

Use `npm run verify:hosted` for full read-only deployed account/browser checks.
Custom hosted probes must use `tools/verification/hosted-runtime.js`, frozen
workload budgets and bounded cleanup; do not run unsupervised one-off scripts.
Preserve full coverage, temporary sleep protection and private failure evidence.
Use `-- --diagnose` for a single full attempt with required per-target Cloudflare
collectors. Complete positive collector readiness before journey work; await
bounded finalization after any outcome. Preserve the original failure and never
replay automatically. Diagnostic evidence must exclude credentials, raw headers,
query strings, proxy URLs and household bodies.
Keep live-tail coverage and strictly reconciled persisted-native evidence
separate. Persisted records cannot clear explicit stream failures or replace
positive collector readiness. Log queries belong to the work budget, never the
15-second cleanup allowance; never replay an app request to obtain its logs.
See [verification deadlines](docs/RELEASE_VERIFICATION.md#deadlines-and-cleanup).
