# Agent log

How AI agents were used to build this, what context they got, what they got wrong, and how it was caught.

## Setup

- **Agent:** Claude (Claude Code, in VS Code), one session for the whole build. No sub-agents. Splitting the
  work would have meant re-explaining the accounting context several times. The sections build tightly on
  each other, and one agent holding the whole context made fewer integration mistakes.
- **Division of labour:**

  | Person | Role |
  |---|---|
  | Dawood (the human) | Product owner and approver: scope, stack, every section's design, and the accounting rules (acting for the finance lead) |
  | The agent | Analysis, implementation, tests, documentation drafts and verification |

- **Context given to the agent:**
  - the brief and the export README;
  - all six export files;
  - a `CLAUDE.md` with the confirmed decisions and the constraints (customer data, one-command run, re-runnable
    ingestion, traceability).
- **Customer data:** the export was shared with the agent (D-005). The built system makes no model calls at
  runtime.

## How the work was directed

1. **Analysis before a plan.**
   - The agent read every file and profiled the data with local scripts. Nothing was sent anywhere other than
     the session itself.
   - It reported the problems with exact counts (duplicates, corrected versions, encodings, payment patterns)
     before proposing anything.
2. **Small, approved sections**, each a separate commit: S0 customer document → S1 schema → S2 parsers →
   NestJS/Prisma refactor → S3 staging → S4 validation → S4b accounting rules → S5 invoice booking → S6
   payments → S7 reports → S8 decisions → S10 packaging.
   - For each section the agent explained the design, implemented, tested, reviewed its own diff and stopped
     for approval.
   - Later, under deadline pressure, the human switched to "continue, I'll review later".
3. **Rules before code.** No booking code was written until the accounting rules (O-1 to O-11) were written
   up with evidence and explicitly approved (S4b, D-029). Where approval was missing (FX and clearing
   accounts), the agent left the amounts open instead of picking accounts.
4. **Verification habits imposed on every section:**
   - **Evidence queries** against the data before stating a rule.
   - **Regression counts** checked independently with SQL.
   - **Mutation checks:** break the rule on purpose and confirm that a test fails.
   - **Database-level guarantees** where code could be wrong: append-only tables, the balance trigger, the
     checksum guard.
   - **A clean-checkout run** in Docker before calling packaging done.

## What the agent got wrong, and how it was caught

| # | Mistake | Caught by | Fix |
|---|---|---|---|
| 1 | Claimed in the accounting-rules draft that suppliers send varied descriptions (the reason for mapping by description) | The agent re-checking its own claim with SQL before review: each supplier uses exactly one description | Text corrected; the real reason stated (D-028) |
| 2 | Guessed "39 credit notes" in a test expectation | The test failed: the data has 40 | Expectation corrected; guessed counts are never written into tests again |
| 3 | Balance trigger read `NEW.id` and `NEW.entry_id` in one PL/pgSQL `CASE`, so **every** entry was rejected | The first real booking run failed atomically and was recorded as `failed`; reproduced in a rolled-back psql transaction | Fixed by a new migration, not by editing the applied one (D-031). Lesson: deferred triggers only fire at commit, so tests must commit |
| 4 | A schema edit's assertion failed, but the next shell commands still ran, **twice**: Prisma created migrations that were empty or incomplete, one of them already applied | Reading the command output | Applied migrations left as they are (the checksum guard forbids edits); fixes in new migrations; shell steps now use `set -e` (D-032, D-036) |
| 5 | Payment warnings were recorded only in the run that booked them, so they looked stale on re-runs | Reviewing issue counts after a re-run | Warnings re-recorded on every run; test added |
| 6 | Wrong gain/loss wording for supplier FX differences | Self-review of the diff | Sign depends on the side; unit test |
| 7 | Passed a partner's wrapper object instead of the partner record | TypeScript | Fixed before running |
| 8 | README issue counts (30/160) did not match the data (31/165) | Comparison with the generated `results.md` | README now quotes the generated figures |
| 9 | Tests depended on a shadow database the agent had once created by hand | **The clean-checkout run in Docker** (1 of 226 tests failed) | The test helper creates it if missing (D-037) |
| 10 | A mutation check silently did not mutate (GNU `sed` syntax on macOS), which would have "proven" a test effective without testing it | Checking that the mutation had actually changed the file | Redone with `perl`; the mutation was then caught by the test |
| 11 | Expected `ColumnNotFound` to come from a query; it came from the deferred trigger | Isolating queries one by one, then testing the inserts in rolled-back transactions | See #3 |

**Things the agent caught that were not its own mistakes:**
- **The missed deadline:** it checked the clock against the date in the email and raised it.
- **Prisma's checksum blind spot:** an empirical probe showed that `migrate deploy` does not detect an edited,
  already-applied migration, which would have been a regression from S1. The checksum guard was added
  (D-019).
- **The "corrected" rule backed by evidence:** it showed in the bank data that "the corrected version wins"
  is right on this export (10 of 10 paid invoices), and that "last row wins" would book wrong amounts. That
  is now a test.
- **Customer data in hand-ins:** it kept names and IBANs out of `docs/results.md`, enforced by a test.

**Where the human overruled or redirected:**
- Moving to NestJS and Prisma after S2.
- Not claiming GoBD compliance.
- Treating observed counts as regression checks, not rules.
- Leaving FX and clearing amounts as open issues instead of booking them.
- Prioritising the CLI over the React UI.

## Transcripts

- The full session transcript is stored by Claude Code locally (`~/.claude/projects/…/*.jsonl`). It is not
  committed, because it contains the customer export verbatim.
- A redacted copy can be provided on request.
- Every decision and correction from it is summarised in [decision-log.md](decision-log.md).
