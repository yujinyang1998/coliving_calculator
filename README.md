# Co-living Cost Calculator

Household billing with personal attendance, owner-published settlements, directed repayments, and retained financial history. The application uses one v3 model and thirteen Cloudflare D1 application tables. Hosted sign-in uses Firebase email/password and exact approved identity mappings.

To continue after the 29 October release on another computer, start with the
[handoff guide](docs/HANDOFF.md). It records completed work, remaining Free
qualification and the private files needed for hosted verification.

## Local development

Use Node.js 24 or newer:

~~~text
npm ci
npm ci --prefix apps/client
npm run dev
~~~

Open http://127.0.0.1:5173. Choose a fictional owner or resident in the local account picker. The frontend and local API use the same billing workflow and D1 schema as the hosted application. Local data persists on this machine; it does not synchronize with hosted data and requires no Firebase or Cloudflare credentials.

Stop the development server before resetting its fictional household:

~~~text
npm run dev:reset
~~~

The supported client is the responsive website. Weixin support and the previous IndexedDB preview have been retired. Current v3 form drafts remain isolated by environment, household and member.

## Hosted environments

| Environment | Website | Data |
| --- | --- | --- |
| Production | [Household](https://coliving-calculator.yujinyang1998.workers.dev) | Current household; approved Firebase identities only |
| Staging | [V3 test household](https://coliving-calculator-v3-staging.yujinyang1998.workers.dev) | Isolated test data and Firebase project |

[Release status](docs/V3_ONLY_RELEASE.md) records verification and the original staging retirement. Local and staging test transactions never enter production.

## Verify and deploy

~~~text
npm test
npm run deploy:staging:check
npm run deploy:staging
npm run deploy:check
npm run deploy
~~~

Deployment uses explicit pinned v3 configurations, tests, a web build and a Wrangler dry run. It does not automatically change the database. The approved testing release on the current paid plan requires fresh financial, authentication, browser, native CPU and recovery evidence. Free-capacity qualification remains a separate requirement before paid access ends on 23 November 2026; see the release status for unresolved findings.

Active Firebase web configuration is private under .private/firebase/firebase-production.json and firebase-staging.json. Set COLIVING_FIREBASE_CONFIG to select an explicit matching file. The files contain projectId, apiKey, authDomain, appId and appOrigin; they must match the chosen target. Passwords and approved identity mappings never belong in browser assets or source control. Hosted verification reads authorized credentials from the Git-ignored root .env only after validating its pinned target.

[Database and maintenance](docs/DATABASE.md) documents the table graph, backup/restore and schema adoption. [Billing behavior](docs/BILLING_V3.md) defines financial and historical workflows. [Hosting](docs/CLOUD_SETUP.md) documents the two retained environments. Original workbooks, bills, credentials, captures and private financial evidence stay outside committed code.
