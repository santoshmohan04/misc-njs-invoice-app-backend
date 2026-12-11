# Phase 5 payment migration dry run

## Scope and verdict

**BLOCKED for historical deployment data.** No configured or production
database was accessed. The only executed dry run used four synthetic invoices
and five synthetic payments in a disposable, loopback-only MongoDB replica
set. Results below validate detection of these fixtures, not the prevalence or
absence of production problems. Production counts are **unknown**.

The read-only inspection was performed after fixture seeding; serialized
documents before and after inspection matched. The inspection itself made no
writes. Its fixture-specific detector is not a general production migration
or a complete currency-aware audit tool.

## Synthetic findings

| Category | Synthetic count | Evidence and interpretation |
|---|---:|---|
| Completed payments with zero/missing collected amount | 1 | P1: `completed`, amount `10.00`, `amount_paid` `0.00`; actual collection is unknown. |
| Paid invoices with incomplete settlement evidence | 2 | A is `paid` with `20.90` due and an unknown P1 collection; B is `paid` with `10.00` due and only `10.00` known collected against `20.00`. |
| Inconsistent invoice balances/status | 3 | A and B have `paid` status with positive due; C records paid `20.00` plus due `40.00` against total `50.00`. |
| Duplicate provider references | 1 group / 2 payments | P4 and P5 use the same synthetic provider reference. |
| Invalid or ambiguous payment statuses | 2 | P4 has raw Boolean `true`; P5 has `mystery`. Neither was automatically interpreted. |
| Currency mismatch | 1 | P3 is EUR while invoice C is USD. |

These categories can overlap and are not additive. Zero `amount_paid` is
flagged as requiring evidence, not assumed to mean either full collection or
no collection. No real provider references or monetary records were used.

## Code and migration risks

- [migratePaymentInvoiceIndex.js](scripts/migratePaymentInvoiceIndex.js)
  creates unique merchant/key and provider-reference indexes before removing
  the old unique invoice index. On duplicate provider references it fails before
  removing invoice uniqueness in the exercised fixture. It changes indexes,
  **not** payments or invoice balances, and is not a historical-data dry-run
  scanner. Existing legacy records can lack an idempotency key.
- [paymentSettlementService.js](src/services/paymentSettlementService.js) and
  [paymentAccounting.js](src/utils/paymentAccounting.js) currently substitute
  `amount` for zero/missing completed `amount_paid`. A separate synthetic
  replica-set probe confirmed a $10 legacy payment with zero recorded
  collection was reported as $10 revenue and caused a new pending payment
  creation to set the invoice paid amount to $10. This guesses an unknown.
- Raw legacy Booleans or unexpected status strings can bypass current API
  validation; the payment schema has no status enum. Currency, tenant
  ownership, orphan references, duplicate idempotency keys, decimal precision,
  and status/balance disagreement require separate analysis. A missing
  `amount_paid` default is not evidence that a payment was settled.

## Safe next steps

1. Keep payment release blocked. Design and validate a read-only,
   currency-precision-aware audit on a separately approved isolated copy. Include
   missing fields, BSON types, tenant/invoice ownership, orphan records,
   duplicate keys, provider references, status ambiguity and timestamps.
2. Obtain authoritative settlement evidence from approved financial records;
   classify unresolved records for manual reconciliation. Never infer a
   historical settled amount solely from the requested payment amount.
3. Design a reviewed, reversible reconciliation with backups, a transaction
   strategy, per-currency control totals and a dry run on a disposable clone.
   Resolve duplicate provider/idempotency references without deleting records
   or weakening uniqueness.
4. Validate the index migration on the reconciled clone; schedule maintenance
   and stop writers before any separately authorized deployment. Reconcile
   payment rows, invoice balances and all report totals afterwards.
5. Fix the independently reproduced accounting, webhook and reporting defects
   in [QA_PAYMENT_PHASE5_AUDIT.md](QA_PAYMENT_PHASE5_AUDIT.md), then repeat
   replica-set, failure, concurrency and client-contract tests.
