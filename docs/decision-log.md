# Decision log

Significant decisions, in the order they were made. Status is **accepted** (agreed and in force) or
**open** (identified, not yet decided; must not be treated as final).

---

## D-001: Technology stack
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** TypeScript on Node.js (`apps/api`), React + Vite (`apps/web`), PostgreSQL 16 via Docker
  Compose, npm workspaces.
- **Context:** matches Agent F's job posting; the scaffold already existed.
- **Alternatives:** Python + pandas would be quicker for data exploration, but is a different stack from the
  one the team uses.
- **Reason:** to show work in the team's own stack.

## D-002: Vitest as the test framework
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** use Vitest for unit and integration tests.
- **Alternatives:** `node:test` (no dependency, but clumsier assertions and TypeScript setup); Jest
  (heavier ESM/TypeScript configuration).
- **Reason:** native TypeScript and ESM, light, and the same tooling family as Vite.

## D-003: Plain SQL migrations with a small runner
- **Date:** 2026-11-30 · **Status:** superseded by D-016 (Prisma Migrate); the S1 SQL survives unchanged as the
  Prisma baseline migration
- **Decision:** numbered `.sql` files applied in order by a small runner that records applied versions in
  the database.
- **Alternatives:** an ORM such as Prisma or Drizzle; `node-pg-migrate`.
- **Reason:** the schema is the core of the design and should be readable as plain SQL. No hidden
  generation step, and nothing else to explain in the walkthrough.

## D-004: No job queue
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** ingestion is one synchronous, re-runnable command.
- **Reason:** a few thousand rows load in seconds. A queue would add infrastructure without benefit for
  version 1. Revisit if exports grow to millions of rows or need to be uploaded through the UI.

## D-005: AI exposure during development vs. at runtime
- **Date:** 2026-11-30 · **Status:** accepted
- **Development (what actually happened):** the full source export (`export/`, including names, e-mail
  addresses and IBANs) was provided to an AI coding assistant (Claude, in Claude Code) during development
  for data analysis and design. The data therefore did **not** stay exclusively on the local machine during
  development. Profiling scripts the assistant wrote ran locally and called no other external service.
- **Runtime (intended architecture):** the application makes no AI model calls. Ingestion, validation,
  booking and matching are deterministic rules, so every posting can be explained by a rule and a source
  row. The system is meant to run on infrastructure the customer controls.
- **Alternatives:** an LLM to classify supplier invoices into expense accounts, or to suggest matches for
  unreferenced payments. Rejected for version 1: the classification task is small (a fixed set of
  descriptions, reviewed once by hand), and "the model said so" is not an explanation a tax advisor
  accepts.
- **Note:** this records the intent. Runtime behaviour is to be verified (for example, no outbound network
  calls) once the system is built.

## D-006: CLI first, review UI if time permits
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** a complete and reliable CLI workflow (ingest, reconcile, report) takes priority. A small
  React review UI (overview, open questions, drill-down to source rows) comes only after that.
- **Reason:** correctness and traceability matter more to the finance lead than presentation. A
  half-working UI on top of an unreliable pipeline is worse than a solid CLI report.

## D-007: Immutable postings; corrections as reversal and repost
- **Date:** 2026-11-30 · **Status:** accepted (principle); detailed rules open, see D-011
- **Decision:** booked journal entries are never updated or deleted. A correction reverses the original
  entry and books a new one, each linked to its source and its reason.
- **Wording:** we describe this as immutable postings, traceability and an audit trail. We make **no**
  claim of GoBD or other regulatory compliance.
- **Reason:** the brief requires re-runnable ingestion (a second export with corrected invoices) and
  traceability of every number. Overwriting postings would lose the history.

## D-008: Issues and decisions are part of the core data model
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** `issue` (something the system found) and `decision` (what the finance lead chose) are
  created in the first schema migration (S1), alongside the lineage tables (`import_run`, `source_file`,
  `source_row`).
- **Reason:** almost every later stage (validation, booking, matching) produces issues and must respect
  decisions. Adding them later would mean reworking those stages.

## D-009: Observed data counts are regression checks, not business rules
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** counts found while profiling the export (for example the number of duplicates or of
  payments that match exactly) are asserted in tests to catch unintended changes. The logic must never
  depend on them, and a changed count is something to investigate, not proof of a bug.
- **Reason:** the next export will have different numbers. Rules must hold for any export.

## D-010: Customer document before building
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** `docs/customer-document.md` was written before any implementation, as the brief asks.
- **Reason:** it fixes who the user is and which questions the system must answer. Later features are
  checked against it.

## D-011: Accounting rules are agreed before booking logic
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** a separate step (S4b) writes `docs/accounting-rules.md` and has it reviewed before any
  booking code (S5) is written. Each open item below is resolved there and then moved to accepted here.

## D-012: Database published on host port 55432
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** docker-compose maps Postgres to host port 55432 (override with `DB_PORT`); the code uses the
  same default, so a fresh checkout runs without a `.env` file.
- **Reason:** port 5432 was already taken on the development machine, and a reviewer's clean machine may well
  run its own Postgres there too.

## D-013: Money as integer cents, rates as scaled integers
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** amounts are parsed with strict patterns directly into integer cents (`1.234,56` → `123456`);
  FX rates into integers scaled by 10^6. Amounts must have exactly two decimals.
- **Alternatives:** JavaScript floats (inexact: rounding errors in sums); a decimal library (another
  dependency for something integers already solve at this scale).
- **Reason:** sums and comparisons must be exact. Values beyond the exact-integer range are rejected rather
  than silently rounded.

## D-014: File-level errors reject the file, row-level errors become issues
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** a file whose header does not match the expected columns is rejected as a whole, because its
  columns cannot be mapped safely. A row with a malformed field is kept with a list of every error in it and
  is reported, not dropped.
- **Reason:** guessing column positions risks booking the wrong numbers; one bad row should not block the
  other rows.

## D-015: Parsers check syntax only; anomalies are recorded, not corrected
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - Encoding is detected per file (strict UTF-8, otherwise Windows-1252) and recorded.
  - Both date formats in the export (`DD.MM.YYYY`, `YYYY-MM-DD`) are accepted, and the format seen is kept.
  - Names are trimmed, and the record notes that trimming happened.
  - Bank references are normalised (`RE2026-…` → `RE-2026-…`), keeping the raw text.
  - Business checks (rounding, duplicates, VAT ids) are left to validation.
- **Reason:** keeps parsing simple and testable, and keeps every change to the source visible.

## D-016: Backend on NestJS + Prisma (Prisma Migrate replaces the SQL runner)
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - The API is a NestJS 12 application, with Prisma 7.10 (stable; the 8.0 release candidate was not used)
    and the `@prisma/adapter-pg` driver adapter on PostgreSQL 16.
  - Prisma Migrate is the only migration system; the S1 runner and its `migrations/` folder were removed.
- **Context:** decided by the project owner after S2, before any ingestion code, so that later modules
  (ingestion, validation, accounting, reconciliation, reporting, decisions) are built in one structure from
  the start.
- **Trade-off:** more dependencies and more framework surface than the minimal scaffold, in exchange for a
  conventional module and dependency-injection structure and typed database access.
- **Modules:** only modules with content exist (`PrismaModule`, plus a health check). Parsing (`src/parse`)
  stays pure functions outside Nest, because there is nothing to inject. Feature modules are added in the
  section that builds them.

## D-017: Baseline the existing database instead of resetting it
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - `prisma/migrations/0_init` is the S1 SQL, byte for byte.
  - `1_drop_legacy_schema_migrations` drops the old runner's bookkeeping table. On a clean database it is a
    no-op.
- **How the existing dev database was moved (no reset, no data touched):**
  1. Compared the database with the migrations using `prisma migrate diff`; the only difference was the
     legacy table.
  2. Snapshotted triggers, CHECK constraints and the partial index from the catalog.
  3. Ran `prisma migrate resolve --applied 0_init`, which records the baseline without running any SQL.
  4. Ran `prisma migrate deploy`, which applied only step 1.
  5. Checked drift again (none), and compared the catalog snapshot (identical).
- **Reason:** the brief's re-runnable ingestion depends on schema history being trustworthy. A reset would
  have hidden whether the migration path actually works on an existing database.

## D-018: Rules Prisma's schema cannot express stay in SQL migrations
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** these live only in migration SQL, and are listed at the top of `schema.prisma` so nobody
  removes them by accident:
  - CHECK constraints;
  - the `forbid_mutation` triggers that make `source_file` and `source_row` append-only;
  - the partial unique index `decision_one_active_per_issue`.
- **Foreign keys:** these are declared `onDelete/onUpdate: NoAction` to match the original SQL, rather than
  Prisma's defaults.
- **Verification:** a test asserts zero drift between migrations, database and `schema.prisma` in both
  directions; another asserts the triggers, CHECKs and partial index exist.
- **Limitation:** `TRUNCATE` does not fire row-level triggers. In production, the application's database
  role should not have `TRUNCATE` (or table-owner) rights on the evidence tables. Not done in this version.

## D-019: Guard against edited migrations before `prisma migrate deploy`
- **Date:** 2026-11-30 · **Status:** accepted
- **Finding (checked, not assumed):**
  - A failing migration is rolled back completely, and Prisma blocks further deploys until it is resolved.
  - An already-applied migration that was edited afterwards is **not** detected by `migrate deploy` or
    `migrate status`; only `migrate dev` checks this.
- **Decision:** `npm run migrate` first runs `src/prisma/verify-migrations.ts`. It compares each applied
  migration's stored checksum (sha256 of `migration.sql`) with the file and refuses to continue on a
  mismatch or a missing file.
- **Reason:** keeps the S1 guarantee that schema history cannot be rewritten silently.

## D-020: Explicit `@Inject()` for Nest constructor injection
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** constructor parameters use `@Inject(Token)` explicitly instead of relying on emitted
  decorator metadata.
- **Reason:** the dev runner (`tsx`/esbuild) does not emit decorator metadata. Explicit tokens work with
  every compiler used here (tsx, Vitest, TypeScript 7), so neither the Nest CLI nor SWC is needed. The build
  is plain `tsc`.

## D-021: An import run is all-or-nothing
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** all files of one `ingest` command load in one database transaction.
  - The run is first recorded as `running` in its own short transaction, so even a crash leaves a trace.
  - Any file-level error rolls back everything from the run, which is then recorded as `failed` with the
    reason.
  - Unrecognised or missing files are refused before a run is created at all.
- **Alternative:** a transaction per file, so that good files load even when another file fails.
- **Reason:** the books should never be built from part of an export. It is also what the customer
  document promises ("you never get half a load booked").

## D-022: A file's identity is its content hash
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - Files whose sha256 has been seen before are skipped and reported with the run that first loaded them,
    whatever their name.
  - New content (the delta, or a re-exported file) is added next to earlier files and never overwrites them.
  - Runs are serialised with a Postgres advisory lock. Without it, two concurrent runs of the same file fail
    on the unique hash (tested).
- **Reason:** re-runnable ingestion without duplicates, and every source row keeps pointing at the exact
  bytes it came from.

## D-023: Staging is a typed, append-only copy of the source rows
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - One staging table per file type; each staging row references exactly one `source_row`.
  - All physical rows, including CSV headers and unparseable rows, are stored as source rows.
  - Staging enforces no business uniqueness: duplicate and corrected invoices are kept, for validation (S4)
    to resolve.
  - Staging tables carry the same `forbid_mutation` triggers as `source_row`.
- **Reason:** every later number can be traced from staging row to source row to file and run, and
  staging can always be rebuilt from the evidence.

## D-024: Unreadable rows become issues, not silent drops
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - A row that fails parsing is stored as a source row, gets no staging row, and is recorded as an issue
    (`PARSE_ROW_INVALID`, severity error). The issue lists every field error and links to the row.
  - The issue fingerprint is file sha256 plus row number, so re-runs do not duplicate it.
  - The run still succeeds, and the CLI reports how many rows could not be read.
- **Reason:** one bad row should not block the rest of the file (D-014), but it must stay visible to the
  finance lead.

## D-025: Which version of a record counts ("corrected wins")
- **Date:** 2026-11-30 · **Status:** accepted for validation; how corrections are *booked* stays open (O-7)
- **Decision:**
  - Rows with identical business content (the date format is ignored) are one record.
  - Repeats within the same file are reported as info. Repeats in a later export are expected overlap and
    raise no issue.
  - When an invoice number has several different versions, the **single version marked `corrected` is
    used, wherever it appears**.
  - Without exactly one `corrected` version, the invoice is excluded (`INVOICE_VERSION_CONFLICT`, error)
    until the finance lead decides.
  - Partners: the latest version from a later export is used, with a warning (master data is expected to
    change).
- **Evidence (checked, and kept as a test):**
  - All 12 invoices corrected in the first export have the corrected row priced about 5 % higher.
  - All 10 of them that were paid were paid **exactly** the corrected amount, including the 4 where the
    corrected row comes before the open row.
  - The 5 delta corrections are about 10 % lower, and their customers had already paid the old amount (4 in
    full, 1 half).
  - Choosing by row order instead would book the wrong amounts for real, paid invoices: a mutation test
    shows the evidence test then fails.
- **Consequence:** 4–5 customers have overpaid after a correction. How to book that is O-8.

## D-026: Validation runs inside every import run, over all loaded data
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - Validation is a pure function from staging to a resolved view plus findings (`validateAndResolve`).
  - `ingest` runs it at the end of every run, inside the run's transaction, even when all files were
    skipped.
  - Findings are recorded as issues by fingerprint: a re-run updates `last_seen_run_id` instead of adding
    duplicates.
  - Later stages call the same resolver, so booking uses exactly what validation decided.
  - The resolved view is **recomputed, not stored**; it is always derivable from immutable staging.
- **Severity:**
  - `error` excludes the item from booking until decided.
  - `warning` keeps the item but needs review or a decision.
  - `info` is a documented automatic step.
- **Limitation:** an issue that is no longer found keeps its old `last_seen_run_id`. Reports must show
  issues seen in the latest run as current. They are not deleted, so history is kept.

## D-027: Exact checks where the data allows them, plausibility checks where it does not
- **Date:** 2026-11-30 · **Status:** accepted
- **Exact:**
  - VAT must equal net × rate, rounded half away from zero, to the cent. All 1,877 rows pass, so no
    tolerance had to be invented.
  - net + VAT must equal gross. 24 invoices are off by exactly 1 cent: a warning, kept for S4b (O-4).
- **Plausibility only:**
  - VAT id: country prefix matching the partner's country, followed by 8–12 letters or digits.
  - IBAN: shape only, no checksum.
- **Not done:** official per-country VAT id formats and VIES lookups, which would need an external service
  (see O-11).
- **Never automatic:** merging partners (K00004 and K00161 are reported as a possible duplicate) or filling
  in a missing country (K00018 gets hints, not a value).

## D-028: Accounting rules are proposed in a separate document and approved one by one
- **Date:** 2026-11-30 · **Status:** accepted (the process); **the rules themselves are PROPOSED, none approved**
- **Decision:**
  - `docs/accounting-rules.md` proposes a rule for R-0 (booking basics) and for each open item O-1 to
    O-11. Each rule comes with the evidence from the loaded export, alternatives, consequences and the
    approver: finance lead, tax advisor or engineering owner.
  - Booking code (S5 onwards) implements only rules recorded here as approved.
  - Where the data cannot settle a question, the document says so instead of choosing.
- **Findings that changed the picture while gathering evidence:**
  - **Payment differences:** all 18 differences of 10.00 € are overpayments, and the 1-cent rounding
    invoices were paid the stated gross (20 of 20).
  - **Refunds and credit notes:** none of the 8 refunds matches a credit note, and no credit note is
    referenced by a payment.
  - **VAT anomalies:** 7 % VAT appears on the same goods as 19 %, and 19 % VAT appears on car insurance.
  - **Supplier mapping:** each supplier uses exactly one description. A first draft claimed otherwise; it was
    checked against the data and corrected before review.
- **Chart additions the proposals depend on (finance lead to decide):** exchange-rate gain/loss accounts and
  a clearing account for unidentified payments.

## D-029: Accounting rules R-0 and O-1 to O-11 approved
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:** all rules in `docs/accounting-rules.md` are approved as proposed, by the project owner acting
  for the finance lead. Booking implements them as written.
- **Provisional (tax advisor before go-live):**
  - 7 % VAT on goods also sold at 19 %;
  - the entertainment-cost split;
  - VAT on car insurance;
  - VAT conversion of USD invoices;
  - K00059's zero-rated sales without a VAT ID;
  - the posting period of delta corrections;
  - the foreign VAT IDs.
- **Not yet added to the chart:** the exchange-rate gain/loss accounts and the clearing account (O-5, O-9).
  They are approved in principle, but no account numbers have been confirmed. Bookings that need them (S6)
  must not use made-up numbers.

## D-030: The journal: append-only, balanced by the database, every entry traceable
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - `journal_entry` and `journal_line` are append-only (`forbid_mutation` triggers).
  - A deferred constraint trigger rejects, at commit, any entry with fewer than two lines or with
    debits ≠ credits. **An unbalanced entry cannot be stored, whatever the application code does.**
    A mutation test showed it: booking the stated net instead of gross − VAT made the database refuse
    the run (`journal entry 10 is not balanced`), and nothing was stored.
  - **Traceability:** every entry names its source row, the run that booked it and its approved rule.
    Every line carries a rule note (for example "O-4 net = gross − VAT (stated net 2298.48 differs by
    0.01)").
  - **Foreign currency:** lines also keep the original amount, the rate and the rate's date.
- **Booking follows the resolved view, idempotently**, inside the import transaction:
  - an invoice not yet booked is booked;
  - one already booked from the same source row is left alone;
  - one booked from a different row is reversed and rebooked on the export date (O-7).
- **No automatic reversal without an approved rule:** a booked invoice that stops being valid raises an
  error issue instead of being reversed, because no approved rule gives that reversal a posting date. An
  invoice that cannot be booked (no rule, no rate, account not in the chart) is left out, with an error
  issue.
- **Amounts:** signed integer cents throughout. Credit notes use the same rules, and their negative amounts
  land on the opposite sides. USD: gross and VAT are converted, and net is the remainder, so every entry
  balances exactly.

## D-031: A migration bug fixed by a new migration, not by editing the applied one
- **Date:** 2026-11-30 · **Status:** accepted
- **What happened:**
  - The first version of the balance trigger read `NEW.id` and `NEW.entry_id` in one PL/pgSQL `CASE`
    expression.
  - PL/pgSQL resolves every field of an expression when it is prepared, so firing on `journal_entry`
    failed for *every* entry, balanced or not.
  - It was caught on the first real run: the run failed atomically and was recorded as `failed`, with
    nothing booked. It was then reproduced in a rolled-back psql transaction.
- **Decision:** the faulty migration was already applied to the dev and test databases, and the checksum
  guard (D-019) forbids editing it. So migration `fix_journal_balance_trigger` replaces the function, and
  the faulty one stays in history.
- **Lesson:** deferred triggers only fire at commit. Tests that roll back never exercise them, which is why
  `accounting.test.ts` commits real entries and also commits a deliberately unbalanced one.

## D-032: Payments are booked by invoice number; FX differences and unidentified payments stay open
- **Date:** 2026-11-30 · **Status:** accepted
- **Project owner's instruction (30.11.2026):** no account numbers are confirmed for exchange-rate gains or
  losses or for a clearing account (O-5, O-9). Those amounts are left as open issues, not booked to made-up
  accounts.
- **What is booked:**

  | Kind | Entries | Rule |
  |---|---|---|
  | Payments matched by the invoice numbers in their reference | 1,299 | O-8 |
  | Bank fees to 6855 | 30 | O-9 |
  | Refunds to the customer identified by exact name | 8 | O-6 |

  - **Payments:** the full amount paid is booked to the partner account, and each payment line names the
    invoice it settles (`journal_line.document_no`). No tolerance, no automatic write-off. Several invoices
    in one payment are settled only if the payment equals their sum; otherwise nothing is allocated.
  - **Refunds:** each is flagged for confirmation.
- **What is not booked:** the 25 "Rechnung" payments from unknown payers (`PAYMENT_UNIDENTIFIED`, error).
  Without a clearing account, the bank account in the books is short by these 25 receipts (+14,457.20 €).
  S7 must show that in the reconciliation.
- **What stays open and is reported per invoice** (recomputed every run):

  | Category | Count |
  |---|---|
  | Part-paid | 56 |
  | Overpaid (after the delta; 18 by exactly +10.00 €, 4 that paid an amount later corrected downwards) | 22 |
  | Exchange-rate differences on fully paid USD invoices (the difference stays on the customer account) | 33 |

- **USD payments:** converted at the booking-date rate, else the last earlier one. Every such line says that
  the EUR value is an estimate, because the statement does not show the EUR amount actually credited (O-5).
- **IBAN check (O-10):** fires when a payment comes from another partner's IBAN. It fires 0 times on this
  export: the 11 payments from the IBAN shared by K00004 and K00161 pay K00004's own invoices.
- **Idempotency:** one entry per bank row, never rebooked. Warnings are re-recorded on every run so they
  stay current. An issue that a correction makes obsolete (RE-2026-00098 part-paid against its old gross)
  stays as history and is no longer current.
- **Process slip, recorded honestly:**
  - A schema edit failed its assertion after `prisma format` had re-aligned the file, so the generated
    `payments` migration contained only the hand-written entry-type CHECK. It also still starts with Prisma's
    "This is an empty migration" comment.
  - It was already applied, so the `document_no` column came in a second migration
    (`payment_line_document_no`) rather than by editing an applied one (D-019).

## D-033: Reports are computed by SQL, carry self-checks, and keep personal data out of the hand-in
- **Date:** 2026-11-30 · **Status:** accepted
- **Decision:**
  - `npm run report` builds the reports from the database with plain SQL, so every figure can be reproduced:
    - the trial balance;
    - open items per invoice (EUR and original currency, status, days overdue at the end of the statement
      period);
    - balances per partner;
    - the bank reconciliation;
    - current issues.
  - **Seven self-checks** run every time, and the command exits with 1 if any fails:
    1. total debits = credits;
    2. every entry balances;
    3. customer balances add up to account 1200;
    4. supplier balances add up to account 3300;
    5. open items + refunds reconcile to 1200;
    6. open supplier items reconcile to 3300;
    7. EUR bank lines in 1800 = booked EUR statement lines.
  - `npm run trace -- <invoice or TX id>` shows where a number came from:
    - every received version, with file, line and raw text;
    - every journal entry and reversal, with rule notes;
    - the payments;
    - the issues, current or historical.
- **Privacy:**
  - `docs/results.md` (committed) contains partner numbers and aggregates only. A test checks that no
    partner name, e-mail, IBAN or contact person appears in it.
  - Full lists with names go to CSV files in a git-ignored `reports/` directory.
- **Stated plainly in the results:**
  - The bank balance cannot be proved: the export has no opening or closing balance.
  - The 25 unidentified receipts are listed, but not booked.
  - USD payment values are estimates.
- **Reproducibility:** `docs/results.md` is generated from a fresh database loaded the documented way (first
  export, then delta), so it shows the 5 delta reversals. The development database, booked after loading,
  has none.

## D-034: Decisions are applied by re-running the pipeline, not by editing results
- **Date:** 2026-12-01 · **Status:** accepted
- **Decision:**
  - The finance lead records a decision against an issue with `npm run decide`. The command then
    re-evaluates the books at once: it starts an import run with no new files, which validates and books
    with the decision applied.
  - **Decision types:**

    | Type | For | Effect |
    |---|---|---|
    | `assign_to_invoice` | unidentified payment | booked against the chosen invoice |
    | `choose_version` | invoice version conflict | the chosen version is booked |
    | `acknowledge` | any issue | seen, left as it is; no booking effect |

  - Entries a decision caused carry its id (`journal_entry.decision_id`). Their line notes say "assigned by
    decision #n".
- **Integrity:**
  - At most one active decision per issue (database index, S1).
  - Decisions are never deleted; withdrawing one records who, when and why.
  - Invalid decisions (wrong type for the rule, an invoice that is not booked, a row that is not part of
    the conflict, a missing reason or author) are refused, and nothing changes.
  - Decisions survive re-runs and new exports, because they are attached to fingerprinted issues (D-026).
- **Reports:** the issue summary shows how many current issues are decided.
- **Not implemented, and why:**
  - **Merging partners:** it has no booking effect here (payments match by invoice number), so
    `acknowledge` records the finance lead's view.
  - **Refunding or writing off overpayments, and booking FX differences:** these need accounts that are not
    set up (D-032).

## D-035: Withdrawing a decision reverses its bookings on their original posting date
- **Date:** 2026-12-01 · **Status:** accepted by engineering; **to confirm with the finance lead**
- **Decision:** when a decision is withdrawn, every active entry it caused is reversed in full, with rule
  `D-035` and the same `decision_id`. The transaction or invoice then counts as not booked again, and its
  original issue is current again.
- **Posting date:** the original entry's posting date. The booking was made in error, so the cancellation
  removes it from the same period.
- **Alternative:** post on the date of the withdrawal. That leaves the period's result unchanged, but shows
  a booking that never should have existed. The approved rules (O-7) only cover corrections from a later
  export, so this choice is flagged for the finance lead.

## D-036: Shell steps stop at the first failure
- **Date:** 2026-12-01 · **Status:** accepted
- **What happened:**
  - For the second time (see D-032), a schema edit failed its assertion, but the following commands in the
    same shell step still ran.
  - Prisma therefore created **and applied an empty migration** (`journal_entry_decision`). It is a no-op,
    but it is in migration history, and the checksum guard rightly forbids editing or deleting it.
  - The intended change went into `journal_entry_decision_id`.
- **Decision:** multi-step commands now run with `set -e` (or every step chained with `&&`), so a failed edit
  stops everything after it.

## D-037: One command from a clean checkout, verified on a clean copy
- **Date:** 2026-12-01 · **Status:** accepted
- **Decision:** `docker compose up --build` is the one documented command. Docker is the only prerequisite.
  The `app` service waits for a healthy database, then runs `scripts/start.sh`:
  1. migrate;
  2. load the first export, then the delta;
  3. report with self-checks;
  4. serve the API.

  `docker compose run --rm app npm test` runs the tests in the same environment.
- **Customer data:** the export is mounted read-only and excluded from the image (`.dockerignore`). The CLI
  uses `tsx` inside the image, so the dev dependencies are installed there. Acceptable for this version; a
  production image would ship only the compiled `dist/`.
- **Verification:**
  - The tracked files were copied into an empty directory (no `node_modules`, no build output, no generated
    client) and started under a separate project name and other ports.
  - Startup output and `/health` were as expected.
  - **1 of 226 tests failed:** the drift test needed Prisma's shadow database, which had once been created by
    hand in development.
  - Fixed: the test helper now creates it if missing. Re-run on the clean copy: 226 / 226.
- **Alternative:** a Node-based `npm run demo`. Rejected: it needs Node 22 on the reviewer's machine, and is
  one more command.

## D-038: A thin review UI over the existing services
- **Date:** 2026-12-01 · **Status:** accepted
- **Decision:** a minimal React UI with four views (overview, issues, open items, trace), served by the API
  on the same port, so the one command still covers everything.
  - **No business logic in it:** every view calls `/api/*` endpoints that delegate to `ReportingService`,
    `DecisionsService` and `IngestionService`, the same code the CLI uses and the tests cover.
  - **Decisions made in the UI** are recorded and applied at once (a re-evaluation run), as `npm run decide`
    does.
  - **Money** travels as cent strings, because BigInt is not JSON. It is shown in German format, because the
    finance lead reads 1.234,56 €.
  - **Links:** the URL hash holds the view (`#trace=RE-2026-00194`), so a view can be bookmarked or sent to
    the tax advisor.
- **Deliberately left out:**
  - **Login and roles:** one trusted user, as the customer document states.
  - **UI component tests:** the behaviour is in the API tests; the UI is typechecked and built in Docker.
  - **UI libraries:** plain CSS, and no router (the URL hash is enough).
- **Verified:** screenshots of every view, API tests (decide, withdraw, errors as HTTP 400), and the UI
  served from a clean-copy Docker run.

---

## Open accounting assumptions (to resolve in S4b)

These are **not decided**. They come from profiling the export and are listed so that no booking logic
assumes an answer silently. **Proposed resolutions, with evidence and approvers, are in
`docs/accounting-rules.md`, approved on 30.11.2026 (D-029).**

- **O-1 Account mapping:**
  - Revenue by VAT rate and customer country: 4400 for 19 %, 4300 for 7 %, 4125 for zero-rated EU
    supplies. 4120 (exports to non-EU countries) appears to be unused, since all foreign customers are in
    the EU.
  - Supplier invoices carry no account. Their 18 distinct descriptions have to be mapped to expense
    accounts. Some have no obvious account in the chart subset (for example "Schulung + Reise",
    "AWS Cloud Services Rechnung"). Whether "Bewirtung Kundentermin" (business entertainment) needs a
    non-deductible split is open.
- **O-2 Input VAT:** the chart has 1406 for 19 % input VAT but no account for 7 %. All supplier invoices
  seen so far are at 19 %. To be confirmed.
- **O-3 VAT anomalies:**
  - Customer K00018 has no country, but a German VAT ID and IBAN.
  - Some of K00018's invoices are in USD and charge 19 % VAT.
  - Customers K00043 and K00059 have invalid VAT IDs, which matters for zero-rating supplies to EU
    countries.
- **O-4 Rounding:** some invoices have net + VAT differing from gross by 0.01 €. Which figure is booked as
  stated, and where does the cent go?
- **O-5 FX:**
  - Which rate date applies to invoices and to payments.
  - Which rate to use on days with no rate in the file (weekends, public holidays).
  - The chart has no account for exchange-rate gains or losses.
  - USD transactions appear on a bank account whose currency is EUR.
- **O-6 Credit notes and refunds:**
  - How credit notes (`Gutschrift`, negative amounts) are offset against open invoices.
  - How "Rückerstattung Gutschrift" refunds, which have no IBAN, are matched to a credit note.
- **O-7 Corrections:**
  - *Which version counts* is settled for validation by D-025 (the `corrected` row, supported by the bank
    data). To confirm with the finance lead.
  - Still open: how corrections arriving in the delta export are booked (reversal plus repost per D-007).
- **O-8 Payment differences:** what gets booked, and what becomes an issue, for:
  - partial payments (often exactly half the invoice);
  - differences of exactly ±10.00 €;
  - overpayments, including customers who paid the original amount of an invoice that was later corrected
    downwards.
- **O-9 Unidentified payments:** incoming payments from IBANs not in the partner list and without an
  invoice number. Is a suspense account needed? The chart subset has none.
- **O-10 Duplicate partner:**
  - K00161 appears to duplicate K00004 (same VAT ID, IBAN and e-mail). Merging them is a decision for the
    finance lead, not an automatic rule.
  - Most IBANs in the export fail checksum validation (synthetic data), so IBANs are checked for format
    only, not rejected on checksum. To be confirmed.
- **O-11 Foreign VAT ids:** by official formats, the export's FR, NL and PL VAT ids look wrong:
  - FR ids have 9 digits (FR + 2 characters + 9 digits expected);
  - NL ids lack the "B01" suffix;
  - PL ids have 9 digits (10 expected).

  They pass the plausibility check (D-027). Whether zero-rated EU supplies to these customers are valid
  without verified VAT ids is a question for the tax advisor.
