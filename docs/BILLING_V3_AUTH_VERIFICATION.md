# Billing v3 authentication acceptance

This is a procedure, not a record that every hosted check has passed. Record
actual results, deployment identity and timestamps in
[the verification record](BILLING_V3_VERIFICATION.md). The architecture and
provisioning instructions are in [Billing v3](BILLING_V3.md).

Production now uses verified Firebase password login. Two independent genuine
owner browser contexts passed 34 read-only checks with every original record
unchanged before saving resumed. Anonymous shell/private-401 checks passed after
the approved Access removal. This does not claim that every procedure below ran
in production; artificial payments and account-recovery tests remain staging work.
The exact results and scoped CPU/anonymous-correlation limitation are recorded in
[the verification record](BILLING_V3_VERIFICATION.md).

Use only the isolated v3 staging site and its Firebase project for these checks.
Do not reset, disable or alter a production account, reuse a production token,
change the household allowlist, or create test payments as an authentication test.
Keep passwords, email addresses, reset links, tokens and complete API responses
out of screenshots, logs and committed evidence.

## Production owner credential handoff

Production account setup is separate from the staging tests below and does not
activate the new household application. The owner approved a generated strong
temporary password. Only its environment-variable names are documented here:
`COLIVING_PRODUCTION_OWNER_EMAIL` and `COLIVING_PRODUCTION_OWNER_PASSWORD` in the
Git-ignored repository-root `.env`. The production and staging credentials remain
separate. Never print those values, attach them to verification evidence, include
them in a URL, pass them as shell arguments, prefix them with `VITE_`, or copy them
into the frontend. Deployment reads only the public Firebase web configuration;
it does not load this credential file.

The temporary label is a setup convention, not a Firebase forced-expiry setting.
For an owner-requested replacement, use **Set up or reset password** on the
active production login page, or the separately authorized official
Firebase reset flow during setup. The owner opens the newest delivered link for
the production project and enters their chosen new password privately. Check that
the new login resolves to the same approved UID/member, and that a fresh request
from the old session is rejected. Changing a password does not change household
permissions, balances or payment history. Do not run artificial financial writes
or disable the production account to test this.

After successful replacement, remove the obsolete temporary password from `.env`,
or update it only when the owner explicitly wants continued local credential
storage. Do not change the saved credential before the new one is verified. Use a
password manager for routine sign-in; a committed README must never contain a
working production email/password pair. Preserve unfinished forms and keep the
other independent session available during an explicitly authorized reset.

Historical preparation record (25 October 2026; the production migration and
cleanup have since completed, as recorded in the [release inventory](V3_ONLY_RELEASE.md)):
local readiness inspection confirmed that the production web
configuration names the production Firebase project and exact application origin,
the private provision record reports a verified owner, and a separate private
mapping contains one exact Firebase UID for the existing primary owner. The
environment file and identity mapping are ignored by Git. Offline preparation
from the revision-1 production-preservation-06 backup preserves all source data
and the original Access identity, adding only the approved Firebase mapping and
its attributed migration receipt. This is not a deployed production migration or
proof of production browser login at that time. The requirement to take a fresh
backup and prepare a fresh bound plan before pausing writes applied to that
completed cutover; it is not an instruction to repeat the migration.

## Existing local coverage

Run these without cloud credentials:

```text
node --test tests/firebase-auth.test.js tests/billing-v3-identities.test.js tests/billing-v3-api.test.js tests/billing-v3-client.test.js tests/billing-v3-native.test.js
```

The verifier tests use real synthetic RSA signatures and controlled Google
account-status responses. They cover wrong project/issuer/audience, tampering,
unverified or changed email, disabled accounts, missing revocation evidence,
bounded signing-key refresh and fail-closed network failures. The reset lifecycle
regression first accepts a session, advances the account's revocation timestamp,
rejects both the old token and a refreshed token with the old authentication time,
then accepts a newly authenticated token. This proves application behavior; it
does not prove that a live Firebase reset email was delivered or completed.

Each certificate/account request has a five-second abort deadline covering both
headers and body consumption. Its timer is cleared on success and failure; an
early successful response does not leave a timeout running in the object. Tests
exercise stalled headers/bodies, invalid/oversized responses and early network
failure, plus actual native workerd timer cleanup. These checks prove cleanup and
retained authentication bounds, not hosted billed duration or quota headroom;
fresh native cloud measurements remain required after deploying the change.

Identity tests require an approved exact provider, issuer, email and UID mapped
to an active member. The API/runtime checks cover resident privacy, recipient-only
confirmation, actor consistency, cross-origin rejection, old-client HTTP 426,
immutable receipts and rollback. Browser tests verify the Firebase SDK boundary
and retained drafts. Local/native results do not replace genuine hosted sign-in.

## Genuine sign-in and session isolation

1. Record the current staging deployment and household revision. Retain the
   existing verified financial-state comparison privately. Do not clear browser
   storage or existing unfinished forms.
2. Use two independent browser profiles with separate cookies and storage. Sign
   the approved owner into one and the approved resident into the other using
   their own Firebase credentials. Confirm the staging label, correct displayed
   identity and expected owner/resident actions.
3. If an email is unverified, the webpage must show the verification controls and
   no household. The user opens the delivered Firebase verification link, returns
   to the same session, and selects **I have verified my email**. The household
   must then load without changing that person's member identity or permissions.
4. Refresh both profiles. Their identities and shared saved revision must persist.
   In the owner profile, retain an unfinished form, sign out, and confirm the
   household disappears. The resident profile must remain signed in. Sign the
   owner back in and check the unfinished form and saved revision.
5. Test the former client endpoint from an already authenticated staging test
   runner: a request to `/api/v2/session` must return HTTP 404 without household
   data. An unauthenticated request must fail authentication first. Do not paste
   bearer credentials into a console command or evidence report.

These steps establish independent-browser behavior. Physical iPhone/Android
checks remain separate, and two tabs sharing one profile are not two identities.

## Password reset and old-session revocation

Perform this after the ongoing financial journeys finish. The user chooses and
enters the final new password. Reset an active test account only with the user's
explicit authorization, through Firebase's official SDK or reset endpoint; do not
change a password merely to obtain a passing report.

1. Leave the selected staging account signed in in one profile with an unfinished
   form retained. Keep the other resident's independent session open as a control.
   Record the household revision and financial comparison before the reset.
2. Open a separate signed-out staging login page. Enter the same approved email
   and select **Set up or reset password**. The response must be neutral about
   account existence. The user opens the newest delivered reset link, verifies
   its Firebase project, and enters a new password privately.
3. In the old authenticated profile, trigger a fresh read by opening Balances or
   refreshing. The old authentication must be rejected, and the webpage must
   remove loaded private household views and return to sign-in. A Firebase SDK
   rejection or API HTTP 401 is acceptable; a generic successful household read
   is not. Previously rendered content cannot be recalled before a new request.
4. A fresh login with the old password must fail. The new password must sign into
   the same member and household. Confirm the retained unfinished form and verify
   exact financial-state equality and unchanged revision. Authentication must
   not create a bill, payment, notification or settlement.
5. Confirm the other resident's session still reads the same household. Retain
   only bounded evidence: target/deployment, time, actor role, outcome/status,
   revision and equality result. Never retain reset links or passwords as evidence.

This reset sequence exercises live revocation without separately disabling or
deleting a live account. Disabled-account and wrong-environment rejection already
have local/native coverage. A hosted wrong-environment test requires another
explicitly approved isolated target with a different Firebase project; do not use
the production household as a negative-test target before rollout authorization.

## Remaining acceptance must be stated precisely

Separate the results for genuine password login, delivered-link verification,
reset/revocation, independent sessions, financial writes and physical devices.
Do not infer reset-email delivery or completion solely from a rejected old
session and a successful new-password login. Keep current sessions usable; no
reset, account disable or password change is implicit in running local checks.

## Observed staging evidence — 25 October 2026

Deployment `f94201b6-68de-494d-b2d7-56d168b4599d` has genuine owner/resident SDK
sign-in evidence in `.private/simplification-20261025/hosted-ui-05.json`:
142/142 browser checks passed, including independent identities/storage,
keyboard login, owner sign-out leaving the resident signed in, same-identity
re-login and retained draft. The browser run made no household writes; revision
44 and its full-state checksum were exactly unchanged.

`password-reset-browser-proof.json` in the same private directory records the
old owner session being rejected and private UI cleared at 09:24:07 UTC, followed
by successful new-password login and retained draft. Its resident recheck at
09:24:32 UTC confirms that resident remained signed in after initialization;
the earlier transient false result is superseded by that completed check.

The requested new password was already effective when checked. **That earlier run did
not submit the password reset**: the attempted call failed before reset submission.
These observations establish old-session rejection and current access recovery,
not delivery/completion of a newly issued reset email. That limitation is superseded
for the later, separately recorded reset below; it does not change the earlier
run's result.

`password-reset-api-02.json` records an actual authorized staging reset using the
official Firebase password-reset email and `resetPassword` REST endpoint. The
fresh email request began at 09:54:09 UTC, and completion was verified at
09:56:15 UTC. The old owner token was rejected with HTTP 401; the new password
signed into the same approved owner UID. Household revision 98 and the complete
saved-household checksum were unchanged. A genuine browser check at 10:03:00 UTC
then confirmed private UI cleared after an old-session request, successful fresh
password login, the owner role and access to the owner's private attendance.
This establishes live reset completion and revocation through the official REST
flow plus subsequent browser access; it is not a claim that the reset submission
itself used the webpage button.

The separate `browser-save-05.json` records a genuine owner webpage save at
09:42:35 UTC on the same deployment. The unfinished draft survived the earlier
password change, its stale save was rejected, and explicit reload/review was
required before saving. The new invoice and provider payment committed together;
the page focused the saved invoice and displayed named rooms. At 09:43:18 UTC the
independent resident browser saw the exact saved bill without owner edit controls.
This artificial financial entry exists only in staging. Its draft-retention
evidence precedes reset02 and is not presented as a second draft-retention test
after that later reset.

Before subsequent read-index work, `v3-before-read-indexes-evidence.json` records
a fresh SQL export at 10:05:30 UTC, matching the API's complete model at revision
98 with zero foreign-key errors. The SQL export and checksums remain private.
This is a backup/equality check, not evidence of a production migration.

Passwords, private email addresses, reset links and tokens are omitted from this
public record. These staging results do not establish physical-device acceptance,
production activation or Free-plan headroom. The
[feature matrix](BILLING_V3_VERIFICATION.md) retains the separate financial,
performance and production-activation gates.
