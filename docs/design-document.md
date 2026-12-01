# Design document

How the ingestion engine works, why it is shaped this way, what was rejected, and what would change as
customers and data grow. Decision numbers (D-…) refer to [decision-log.md](decision-log.md), and rule numbers
(O-…, R-0) to [accounting-rules.md](accounting-rules.md).

## 1. The problem in one paragraph

A finance lead hands over an export from the old system: partners, invoices, bank statement, FX rates and the
chart of accounts. A month later a second export arrives. They need:
- the books in the new system;
- a clear account of what loaded and what did not;
- only the decisions that are theirs to make;
- and, for every number, an answer to "where did this come from?" that they can give their tax advisor.

The data has real-world problems:
- two encodings and two date formats;
- duplicate rows and corrected invoice versions;
- a duplicate customer;
- USD on a EUR account;
- partial, over- and unreferenced payments;
- 1-cent rounding differences.

## 2. Pipeline

One `ingest` command is one **import run**, and runs in **one database transaction**:

```
files ──► parse ──► stage ──► validate ──► book invoices ──► book payments ──► issues
          (pure)    (lineage) (resolve)    (journal)         (journal)
```

| Step | Code | What it does |
|---|---|---|
| Parse | `src/parse/` (pure functions) | Encoding (strict UTF-8, else Windows-1252), German numbers into **integer cents**, both date formats, CSV with physical line numbers, bank-reference normalisation. A bad header rejects the file; a bad field makes a row error |
| Stage | `src/ingestion/` | sha256 of the file's bytes: content seen before is skipped. Every physical row goes to `source_row` (raw text, line number); every parsed row goes to a typed `stg_*` table pointing at its source row |
| Validate | `src/validation/` (pure `validateAndResolve`) | Staging in, **resolved view** plus findings out. The resolved view is the version of each partner, invoice and transaction that counts (identical repeats collapsed, the `corrected` version wins, conflicts excluded). Findings become issues |
| Book | `src/accounting/` (pure rules plus persistence) | Makes the journal follow the resolved view, idempotently: book what is new, leave what is unchanged, reverse and rebook corrections. Payments are matched by invoice number only |
| Report | `src/reporting/` | SQL over the journal, plus seven self-checks |
| Decide | `src/decisions/` | Records the finance lead's decisions; the next run (started at once) applies them |
| Review UI | `src/review/` (REST) and `apps/web` (React) | Thin views over the same services: overview, issues (decide and withdraw), open items, trace. Served by the API on the same port |

**Transaction boundaries (D-021):**
- The run row is committed first with status `running`, so even a crash leaves a trace.
- Everything else (staging, validation, issues, journal) commits together, or not at all.
- On failure, a separate transaction records the run as `failed` with the reason.
- Runs are serialised by a Postgres advisory lock. A test proves that without it, two concurrent runs fail.

## 3. Data model

```
import_run ─┬─< source_file ─< source_row ─┬─ stg_partner / stg_invoice / stg_bank_transaction / stg_fx_rate / stg_account
            │       (sha256 unique)        │      (one staging row per source row)
            │                              ├─< journal_entry ─< journal_line     (entry: source row, run, rule, reverses, decision)
            │                              └─< issue_source_row >─ issue ─< decision
            └── (first/last seen run of each issue)
```

| Table | Key properties |
|---|---|
| `source_file`, `source_row` | Append-only (trigger). The evidence; never changes |
| `stg_*` | Typed copy of the evidence, append-only. **No business uniqueness:** duplicate and corrected invoices are real data, and validation decides what they mean |
| `issue` | Unique `fingerprint` (rule + entity + facts, built from file hash + line, never database ids). Re-runs update `last_seen_run_id`; issues no longer found stay as history |
| `decision` | At most one active decision per issue (partial unique index). Withdrawn, never deleted |
| `journal_entry`, `journal_line` | Append-only. **A deferred constraint trigger rejects any entry that does not balance at commit.** Integer cents; foreign-currency lines keep the original amount, rate and rate date. Each line has a rule note; payment lines name the invoice they settle |

**The resolved view is recomputed, not stored (D-026).** It is a pure function of immutable staging plus active
decisions, so it can never drift from the evidence. At about 3,000 rows it takes milliseconds.

## 4. Why this shape

| Decision | Alternative rejected | Reason |
|---|---|---|
| Deterministic rules, **no AI model at runtime** (D-005) | LLM classification of expense accounts, fuzzy payment matching | "The model said so" is not an answer for a tax advisor. The only classification (18 supplier descriptions) is a reviewed table |
| Integer cents everywhere (D-013) | Floats; a decimal library | Exact sums with no dependency. The database checks balance in integers |
| Append-only journal, with corrections as reversals (D-007, D-030) | Updating bookings in place | Required for a re-runnable delta with traceable history. Enforced in the database, not by convention |
| Balance enforced by the database (D-030) | Checking only in code | A mutation test showed it: a 1-cent imbalance made Postgres refuse the whole run |
| Content-hash file identity (D-022) | File name or row-level upserts | The same bytes are never loaded twice; renaming a file changes nothing; the delta is new content alongside the old |
| Accounting rules agreed before code (S4b, D-028/029) | Coding plausible defaults | Several "obvious" defaults turned out to be wrong in the data (for example, the ±10 € differences are all overpayments) |
| No account invented for FX or clearing (D-032) | Using typical SKR04 numbers | Not approved by the customer. The amounts stay open, visibly, instead |
| CLI and reports first, then a thin UI (D-006, D-038) | A UI with its own logic | The UI calls only the services the CLI uses and that are tested, so it cannot show or do anything else |
| NestJS and Prisma (D-016) with SQL-only rules in migrations (D-018) | An ORM-only schema | Prisma cannot express triggers, CHECKs or partial indexes, so they live in migration SQL, with drift tests in both directions |

## 5. Re-runs, deltas and failures

- **Same export again:** every file is skipped; validation re-runs and re-marks the issues as seen; booking
  finds everything unchanged.
- **Delta:**
  - it is new content, added next to the earlier rows;
  - invoices it corrects are reversed and rebooked on the export date (O-7);
  - payments already booked stay as they are, and their differences are recomputed (4 customers are now in
    credit).
- **Bad row:** stored as a source row and recorded as an issue (`PARSE_ROW_INVALID`); the rest of the file
  loads.
- **Bad file or crash:** nothing from the run remains; the run is recorded as `failed` with the reason. The
  customer sees "Import run #n failed. Nothing from this run was loaded. Reason: …".
- **A booking that cannot be justified** (no rule, no FX rate, account not in the chart): not booked, error
  issue. Never guessed.

## 6. Testing

231 tests in 16 files, run from a clean checkout with `docker compose run --rm app npm test`:
- **Unit tests** for every parser and rule, built from real edge cases in the data.
- **Integration tests** against a real Postgres for staging, validation, booking, payments, reports and
  decisions. Counts on the real export are **regression checks** (D-009), not business rules.
- **Database guarantees** tested directly: append-only tables, the balance trigger, CHECKs, migration drift,
  checksum guard.
- **Mutation checks** were used throughout: every important rule was deliberately broken once, to confirm
  that a test fails.

## 7. What changes as customers and data grow

| Growth | Change |
|---|---|
| More exports per customer | Nothing structural. Issue history and decisions already carry across runs |
| Many customers | A tenant id on every table (or a schema per tenant); the accounting rules (`rules.ts`) become per-tenant configuration with an approval workflow; account mappings in the database instead of code |
| 100× the rows | Batch staging and booking instead of one transaction holding everything (the timeout is 120 s today); store the resolved view incrementally instead of recomputing it; COPY instead of `createMany` |
| More formats (DATEV, other ERPs) | A parser per format producing the same staging tables. Everything after staging is unchanged |
| Real bank feeds | Statement balances (missing in this export) would allow proving the bank balance; matching could use IBAN as a second signal |
| More people working in the UI | Authentication and roles (finance lead decides, tax advisor reads), and an audit of who viewed what. Today it assumes one trusted user |
| Go-live | FX and clearing accounts approved (D-032); tax-advisor items closed (D-029); real IBAN checksums switched on (O-10); the database role without TRUNCATE/owner rights (D-018) |

## 8. Known limitations

- **The bank balance cannot be proved:** the export has no opening or closing balance. Every statement line is
  either booked or listed, which is the strongest statement possible here.
- **USD payment values are estimates** (reference rate on the booking date); the statement does not show the
  EUR amount credited.
- **25 receipts are unbooked, and FX differences stay on customer accounts,** until accounts are set up.
- **Partner merges, refunds of overpayments and write-offs** have no decision type yet, because they need the
  missing accounts or have no booking effect.
- **The review UI has no login** and is meant for one trusted user on a machine the customer controls. It has
  no component tests: its behaviour is covered by API tests (`review.e2e.test.ts`) and checked by building it.
- **Two migrations are harmless leftovers of process slips** (an empty one, and one that is "empty" plus a
  CHECK). They are recorded in D-032 and D-036, not rewritten.
