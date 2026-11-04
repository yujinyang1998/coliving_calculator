# Household billing

Vocabulary agreed during the proposed billing-simplification discussion.

## Language

**New bill**:
A household expense recorded after its provider has been paid. The person recording
it is normally the payer, but may record it on another payer's behalf.

**Payer**:
The person who paid the provider for a bill. This can differ from the person who
entered the bill.
_Avoid_: Recorder, when identifying whose money paid the provider.

**Tenancy**:
A person's occupancy of a room during a particular period, distinct from their
day-to-day presence or absence. A replacement tenant has a separate identity and
does not inherit the former tenant's charges, payments or attendance history.
A returning resident keeps the same person/account and starts a new tenancy
interval, retaining their earlier stay, history and outstanding balances.

**Resident record**:
A household's record of a person and their tenancy, attendance, charges and
payments. It can exist before the person connects a login account.

**Household membership**:
The association between a login account and its resident record in one household.
One account can have several memberships, with each household's roles, history
and balances kept separate.

**Household invitation**:
An owner's time-limited, single-use offer to connect an account to one resident
record in a household. Its link, QR and code are different ways to open the same
invitation. The accepting signed-in, verified account becomes linked immediately.

**Bill checklist**:
The household's configured list of expected bills, used to establish whether its
bills for a billing month are complete.

**Not due**:
An owner's reasoned declaration that an expected bill is not due for a billing
month. It resolves the checklist item without creating a zero-value bill.

**Attendance calendar**:
A resident's record of presence and absence dates, independent of any bill's
service period.

**Guest-day**:
One guest counted on one recorded date, separate from the resident's own
Present or Away status; two guests on that date contribute two guest-days.
An overnight stay belongs to its starting date, and no guest entry means zero.
_Avoid_: Additional Present days, which would misstate the resident's attendance.

**Guest host**:
The resident responsible for a guest's allocated bill share, including when the
host is Away; the guest does not need an account or separate payment balance.

**Attendance confirmation**:
A declaration, made by saving, that the recorded Present or Away values are
correct for those dates. Unrecorded or deliberately cleared dates remain
Unconfirmed. Earlier blanks filled as Present while marking dates become
confirmed only when those values are saved.
An owner's saved amendment requires no further resident approval, but the resident
must be notified and shown the amendment.

**Incomplete historical attendance**:
Imported attendance counts whose entries are not yet complete. The presence of a
count alone does not establish confirmation; affected calculations must wait for
the missing coverage to be resolved.

**Split calculation**:
The calculation of what each resident owes each payer, initiated when the owner
chooses. It requires complete bills and confirmed attendance for the covered
service dates and may cover more than one billing month.
An incomplete earlier billing period blocks settlement of a later ready period.
_Avoid_: Monthly close, because the owner chooses when to perform the split.

**Settlement**:
The payment instructions published by the owner after reviewing a split
calculation, showing how much residents should pay and to whom.
_Avoid_: Receipt confirmation, when describing publication of these instructions.

**Settlement amendment**:
A replacement version of published payment instructions, permitted while no
repayment has been recorded against that settlement. The earlier version remains
in history, and every household member is notified of the amendment.

**Settlement correction**:
A separately recorded change to charges after a repayment is pending or confirmed,
included in a later settlement or an immediate correction settlement. It preserves
the earlier published charges and payment history.

**Directed obligation**:
An amount one resident owes a particular payer. Charges owed to the same payer
may be combined, but an opposing obligation remains separate.
_Avoid_: Net balance, when describing the amount payable to a particular person.

**Repayment**:
Money sent by a resident to another resident to meet a settlement obligation.
Receipt is confirmed by the actual recipient, either after a sender's report or
through a recipient-recorded receipt.

**Recipient-recorded receipt**:
A payment recorded and confirmed directly by the person who received it,
without requiring an earlier sender report. It retains the actual sender and
recipient as well as the recipient's identity as recorder.

**Carried balance**:
An unpaid amount from an earlier settlement that remains payable alongside new
charges in a later settlement.

**Outstanding balance**:
The total a resident still owes across published settlements in one household,
including carried balances. Unpublished estimates and amounts owed back to the
resident are separate; a reported payment remains outstanding until receipt is confirmed.

**Payment credit**:
Money received beyond a resident's currently published debt, including an advance
payment. It belongs to the same resident, recipient and household. Existing debt
is cleared oldest first; remaining credit automatically covers that recipient's
next published charges oldest first, with its use visible in history.

**Full-period absence fallback**:
When the residents sharing a bill and their guests have no actual presence across
its entire service period, calculate that bill's attendance-based shares as though
each participating resident was Present on every date within their tenancy during
that period. Continue
using its split rule. An empty
week within a period otherwise containing attendance does not trigger this
fallback. The calendar retains the actual Away values; Unconfirmed dates do not
establish full-period absence.

**Fixed equal share**:
A bill divided equally among its selected eligible residents, counting each once
regardless of Away dates, sharing a room or moving between rooms.

**Fixed room share**:
An equal portion of an Internet or Refuse bill allocated to each room with an
included resident's tenancy overlapping its service dates, independent of
attendance or guests. Simultaneous roommates divide it by named proportions;
successive occupants divide it by tenancy duration.

**Attendance-based share**:
A bill apportioned by its chosen person-day or room-day rule. Residents with zero
Present days have no own-presence share unless the full-period absence fallback
applies, but can still owe their guests' shares. Room-day rules follow dated room
assignments. Named proportions apply
among participating roommates; successive occupants' parts depend on their
applicable days rather than an invented fixed roommate ratio.

**Refund obligation**:
An amount the original payment recipient owes back after a correction establishes
an overpayment. It is payable immediately or carried into a later settlement,
without automatically offsetting opposing obligations.

**Notification**:
An account-wide in-app notice that identifies its household and links to the
relevant record. Reading marks it seen without resolving it. An unresolved issue
stays in Needs attention until fixed; resolved notices move to Recent updates.
There is no manual dismissal in the initial design.
