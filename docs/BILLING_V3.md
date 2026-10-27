# Household billing: personal attendance and published settlements

This is the single supported application model. Current deployment and verification status is recorded in [release status](V3_ONLY_RELEASE.md).

## Product contract

Billing v3 is the sole supported workflow. The earlier per-bill
attendance/finalization implementation is retired by the combined cleanup.

The October 26 startup candidate is tracked separately in
[implementation status](IMPLEMENTATION_STATUS.md). It is verified in staging;
production promotion is held by the account Free-capacity gate.
`GET /api/v3/startup` accepts `section` (`home`, `bills`, `attendance`, `balances`,
`household`, `notifications`), optional `periodId`, one of `billId`/`invoiceId`, and
attendance `memberId`/`start`/`end`. Its authenticated envelope has scope `startup`
and `data: { section, billingPeriods, selectedPeriodId, page }`. Explicit bill or
invoice selection resolves within the authenticated household. Ordinary loading
uses the earliest ordered period; an empty household remains empty. Attendance
ranges remain bounded to one year and resident visibility remains personal.

Startup projections are page-specific. Home counts cannot supply full Bills
forms; detailed endpoints remain supported. Initial failures remain blocked with
retry/sign-out, while matching tab-memory previews remain read-only during
revalidation. After authenticating the draft scope, a restored selection mismatch
can require one follow-up startup read. Forms load complete dependencies and
required controls before editing and preserve pending/reviewed identities on
failure. No authorization cache or persistent server-data cache is introduced.

1. Configure expected bill categories and split rules. Opening a billing period
   snapshots its checklist. Every item needs matching bills or Not due with a reason.
2. New bills are already paid to the provider. The recorder is the default payer;
   an explicit alternative payer and actual payment date are supported. Saving a
   grouped invoice creates its charges and full provider payments atomically.
   Imported or migrated unpaid records remain unfunded review items.
3. Residents save personal attendance without choosing a bill. Saving a coverage
   range confirms the selected absences and declares its other days present.
   Unconfirmed coverage remains unknown. Historical recorded counts stay counts.
4. Calculate through an ending period. Earlier unresolved periods are included;
   missing bills or required attendance block publication. Fixed splits do not
   require attendance. Shared-room weights remain explicit.
5. Publish freezes the reviewed targets and exact calculation in an immutable
   snapshot and notifies the household. Existing unpaid obligations carry forward
   by identity; publishing another period never charges an old bill again.
6. Senders record actual transfers. Pending entries remain visible without reducing
   debt. Only the recipient confirms an ordinary receipt. Owners may reconcile
   imported historical receipts with actual dates, allocations and a reason.
7. Before any repayment has ever existed, publish a retained replacement version.
   Afterwards use linked corrections. A previously valid pending $10 can still be
   confirmed after a correction to $6; confirmation creates a separate $4 refund.
   Corrections/refunds/reversals stay within the original charge chain. Unrelated
   opposing debts are never automatically offset.
8. Attendance amendments notify the other party. Unchanged confirmations and
   initial entries do not create amendment notices. Notices stay until dismissed,
   remain in history, and show the current payment/settlement status.

Historical repayment assertions are evidence, not transactions. Unknown actual
dates, amounts or allocations remain unresolved and block duplicate payment
requests. Private household-specific facts are kept outside this repository.

## Thirteen active tables

The physical names retain their `bv3_` prefix. These thirteen tables are the
only application schema supported by the current code. Platform tables and
`d1_migrations` are additional bookkeeping. The guarded forward cleanup and
actual hosted removal status are recorded in [database maintenance](DATABASE.md)
and the [release record](V3_ONLY_RELEASE.md).

| Logical table | Stored information |
| --- | --- |
| households | Revision, primary owner, currency, split rules, room names, expected bills, entry presets and source evidence |
| members | Stable current/former residents, role, room and tenancy boundaries |
| login_identities | Verified provider/issuer/subject/email mapped to a member; no passwords |
| billing_periods | Ordered periods, expected-bill checklist, Not due reasons and workbook evidence |
| invoices | Ordered charge grouping through bill positions, provider totals and review/room-weight settings |
| bills | Category, amount, GST, multiplier, participants, service dates and source kind |
| attendance | Explicit personal date rows or separately typed historical count rows |
| settlements | Published versions and immutable JSON calculation/evidence snapshots |
| obligations | Directed charge/refund chains and corrected amounts |
| payments | Provider payments, ordinary transfers and owner-reconciled historical receipts with retained status history |
| payment_allocations | Exact cents from a transfer applied to an obligation |
| notifications | Recipient-specific notices, target references, dismissal and history |
| command_history | Immutable command receipts, reasons and retained legacy audit evidence |

```mermaid
erDiagram
  households ||--o{ members : contains
  households ||--o{ billing_periods : orders
  members ||--o{ login_identities : authenticates
  members ||--o{ attendance : records
  billing_periods ||--o{ attendance : historical_counts
  billing_periods ||--o{ invoices : groups
  billing_periods ||--o{ bills : includes
  invoices ||--o{ bills : orders
  bills ||--o{ attendance : legacy_counts
  households ||--o{ settlements : publishes
  settlements ||--o{ obligations : creates
  bills o|--o{ obligations : ordinary_charge
  invoices o|--o{ obligations : historical_charge
  obligations o|--o{ obligations : correction_chain
  members ||--o{ payments : sender_or_recipient
  bills o|--o{ payments : ordinary_provider_payment
  invoices o|--o{ payments : historical_provider_payment
  payments ||--o{ payment_allocations : allocates
  obligations ||--o{ payment_allocations : receives
  members ||--o{ notifications : receives
  settlements o|--o{ notifications : concerns
  payments o|--o{ notifications : concerns
  attendance o|--o{ notifications : concerns
  households ||--o{ command_history : retains
  members o|--o{ command_history : acts
```

All child tables also carry a household foreign key. A provider payment targets
exactly one ordinary bill or imported invoice. A transfer targets obligations
through allocations. Settlement snapshots retain period/bill references as JSON;
the graph does not pretend those arrays are SQL foreign keys. See
`database/billing-v3/0001_model.sql` for authoritative columns and constraints.

## Authentication and maintenance

Hosted authentication is Firebase-only. Exact approved issuer/subject mappings are required; passwords are held by Firebase, not D1. Financial residents do not automatically receive login access.

The responsive web client and isolated fictional local development use the same v3 workflow. Historical counts, original source evidence, immutable snapshots, historical funding and reconciliation remain valid current data. Removing the previous implementation does not remove these capabilities.

See [database maintenance](DATABASE.md), [hosting](CLOUD_SETUP.md), and the [README](../README.md) for current commands.
