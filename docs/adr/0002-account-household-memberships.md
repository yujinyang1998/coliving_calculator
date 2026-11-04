---
status: accepted
date: 2026-11-01
---

# Reuse an account across separate household memberships

The mobile design discussion accepted one login account with separate household memberships, allowing a resident to join another household while retaining their own old records and unsettled payment actions. Each membership connects to that household's existing resident record; roles, tenancy, attendance, charges and payments remain household-scoped. This preserves financial history without repointing an account's original household association, copying balances or merging residents.

This is an accepted design direction, not an implemented authentication change. The current backend resolves an authenticated identity to one household/member and has a globally unique provider/issuer/subject mapping. Supporting several memberships requires a separate implementation and authorization review. The accepted invitation flow uses sharing first, with QR and code representing the same personal, seven-day, single-use invitation. A valid invitation links the accepting signed-in, verified account immediately, without an owner approval step or an intended-email match. See `work/design/mobile-owner/DESIGN.md` for the saved design scope.
