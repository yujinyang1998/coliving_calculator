# Cloud connection bootstrap

See [implementation status](IMPLEMENTATION_STATUS.md) for database capabilities.
At the last recorded authorization check, Wrangler was not authenticated. Authorization
was not rechecked during documentation cleanup. Confirm the account's Free plan before
provisioning; no paid plan or billing upgrade is authorized.

The root wrangler.jsonc combines the generated web assets with a Worker and DB binding.
The first migration contains schema_metadata only. It deliberately does not store
tenant data. All /api data routes deny access; login and household authorization are
not implemented. The UI does not save to this database yet.

## Local checks

```text
npm run build:web
npx --no-install wrangler d1 migrations apply DB --local
node --test tests/api.test.js
npx --no-install wrangler dev
```

GET /api/health reports readiness after migration. It returns only status, not database
identifiers or errors. This is a bootstrap check, not an authenticated household API.
Local state and local secrets are excluded from Git.

The API tests are included in npm test. Convenience commands: npm run db:migrate:local,
npm run dev:cloud and npm run deploy:check (build plus deployment dry run only).
Never treat a dry run as confirmation of a hosted connection. Avoid frequent health
polling since readiness reads D1. Follow the migration policy in the
[engineering plan](ENGINEERING_PLAN.md).

## Hosted setup (pending local account authorization)

Database creation is a near-term requirement of the business-logic-first web/mobile
plan, not a WeChat prerequisite. Local D1 exists but only with metadata. Business
schema creation and hosted provisioning are two separate unfinished deliverables.
Implement residents/stays, service-dated bills, statements/member lines, provider
payments, reimbursements and allocations through tested migrations, alongside identity
and household isolation. See PROJECT_PLAN.md and SETTLEMENT_PLAN.md.

This is the single provisioning procedure, not evidence that remote commands have run.

1. From the repository root, run `npx --no-install wrangler login` and complete
   browser authorization personally. Do not paste credentials into chat.
2. Inspect the account with the following command, then confirm the intended account
   and Free plan before proceeding:

```text
npx --no-install wrangler whoami
```

3. Check the intended account for an existing development database to avoid duplicate
   provisioning. If it does not exist, create it explicitly:

```text
npx --no-install wrangler d1 create coliving-calculator-dev
```

4. Put the actual database_id into the existing DB binding, preserving migrations_dir.
   Review the target and migrations, then apply explicitly to the remote database:

```text
npx --no-install wrangler d1 migrations apply DB --remote
```

5. Verify the applied schema and record the outcome before deployment. Do not treat
   local migration success or a deployment dry run as evidence of a hosted connection.

Never use a temporary anonymous preview account or enable billing as a substitute for
authorization. Automatic resource creation is not intended.

Deploy only after checking the web output contains synthetic data and no private sources.
Before adding household persistence, agree login/recovery and visibility policy, implement
scoped repositories and authorization tests, and add reviewed schema migrations. Do not
expose unauthenticated read/write routes as a shortcut for demonstrating database access.