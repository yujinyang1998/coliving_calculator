# Hosted v3 configuration

The application retains two Firebase-backed environments. See [release status](V3_ONLY_RELEASE.md) for completed checks and live retirement status, [database maintenance](DATABASE.md) for schema operations, and [billing behavior](BILLING_V3.md) for the current financial contract.

| Target | Worker | D1 | Firebase |
| --- | --- | --- | --- |
| production | coliving-calculator | coliving-calculator-household | coliving-auth-production |
| staging | coliving-calculator-v3-staging | coliving-calculator-billing-v3-staging | coliving-auth-staging |

Production uses wrangler.billing-v3-production.jsonc; staging uses wrangler.billing-v3-staging.jsonc. Both pin the existing account, database, origin and SQLite Durable Object. The object serializes authenticated API work; D1 stores household records. Public assets contain only the login shell/application code. Every private API requires a valid verified Firebase account and its approved exact identity mapping.

Active web configuration is under .private/firebase/firebase-production.json or firebase-staging.json. Each file contains projectId,apiKey,authDomain,appId,appOrigin and must match its explicit target. COLIVING_FIREBASE_CONFIG may select another matching file. Credentials are separate Git-ignored .env values and never loaded by ordinary local dev or deployed in assets. Firebase owns passwords/reset; D1 contains no passwords. No service-account administrator key is needed for runtime authentication.

Run npm run deploy:staging:check or npm run deploy:check for tests, build and a dry run. npm run deploy:staging and npm run deploy deploy only the selected current target, using the same frozen reviewed config for dry run/upload. Deployment never automatically applies SQL, changes authentication policy, or restores data. It validates anonymous shell/API protection afterwards. The approved paid testing release also requires fresh authenticated correctness, browser, native performance and recovery evidence. Free qualification remains separate before 23 November 2026; see the release status for its unresolved findings.

For a read-only genuine staging preflight:

~~~text
node tools/verification/billing-v3-hosted.js --output .private/current-v3/NEW-PREFLIGHT.json
~~~

Financial verification requires the explicit --writes --run-id UNIQUE arguments and is restricted to staging. Production receives read-only owner/resident checks; no synthetic financial transactions are created there.

The original Access-based staging Worker,D1 and exclusively owned Durable Object are retired by the approved cleanup. The guarded tools/retire-original-staging.js inventories exact pinned resources and external references before its separate --apply operation. Shared account resources and both active Firebase projects are retained.
