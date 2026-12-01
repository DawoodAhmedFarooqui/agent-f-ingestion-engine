# Ingestion engine: Nordlicht Werkzeuge GmbH

Take-home case study for Agent F (Full-Stack Engineer: Data, Infrastructure & AI). It is the first version
of an engine that migrates a customer's old accounting export into new books:
- every invoice, credit note and payment is booked to the customer's chart of accounts;
- the open items are listed;
- whatever the engine could not decide goes to the finance lead as an issue;
- every booked number can be traced back to the line of the export it came from.

## Run it (one command)

Requirements: Docker. Nothing else needs to be installed.

```bash
docker compose up --build
```

This does the following:
1. starts PostgreSQL 16 and applies the database migrations;
2. loads the first export, then the delta export from a month later (`export/invoices_delta_2026-10-31.csv`),
   exactly as the customer would deliver them;
3. validates, books invoices, credit notes and payments, and prints what loaded, what did not and why;
4. prints the report with its **seven self-checks** (all must pass);
5. serves the **review UI on http://localhost:3000**, with the API on the same port (`/health`, `/api/...`).

It is safe to run again: files that were already loaded are recognised by their content and skipped.

Open http://localhost:3000. It has four views:
- **Overview:** self-checks, open items, unbooked bank lines, trial balance.
- **Issues:** filter, decide, withdraw. Each decision is applied at once.
- **Open items.**
- **Trace:** where a number came from. Links like `#trace=RE-2026-00194` can be shared.

The same is available on the command line, in a second terminal:

```bash
docker compose exec app npm run trace -- RE-2026-00194   # where did this number come from?
docker compose exec app npm run issues -- --severity error
docker compose exec app npm run report                   # report and self-checks
docker compose run --rm app npm test                     # the test suite (231 tests)
```

If port 55432 or 3000 is taken on your machine: `DB_PORT=55499 API_PORT=3001 docker compose up --build`.

To start again from an empty database: `docker compose down -v`.

## What the finance lead can do

| Command | What it does |
|---|---|
| `npm run ingest -- <files or directory>` | Load export files. All-or-nothing per run; known files are skipped |
| `npm run report [-- --results docs/results.md] [-- --csv reports]` | Trial balance, open items, partner balances, bank reconciliation, issues, self-checks |
| `npm run trace -- <invoice no or TX id>` | Every version received (file, line, raw text), every booking and reversal with its rule, payments, issues |
| `npm run issues [-- --rule … --severity … --undecided]` | Current issues to review or decide |
| `npm run decide -- <issue id> <type> … --reason "…" --by "…"` | Record a decision; the books are re-evaluated at once |
| `npm run decide -- withdraw <decision id> --reason "…" --by "…"` | Withdraw a decision; the bookings it caused are reversed |

Decision types:
- `acknowledge`, for any issue;
- `assign_to_invoice --invoice RE-…`, for an unidentified payment;
- `choose_version --row file.csv#line`, for an invoice whose versions conflict.

Inside Docker, prefix the commands with `docker compose exec app`.

## Results

[`docs/results.md`](docs/results.md) holds the numbers the system produced, generated from the database by
`npm run report`. In summary:

| | |
|---|---|
| Loaded | 6 files, 3,664 source rows; all of them could be read |
| Booked | 1,770 invoices and credit notes, 5 delta corrections (reversed and rebooked), 1,299 payments, 30 bank fees, 8 refunds |
| Not booked | 25 receipts from unknown payers (no clearing account set up yet) |
| Issues | 221 current: 25 errors (not booked until decided), 165 warnings (booked, need review), 31 info; each linked to its source rows |
| Self-checks | all 7 pass, including debits = credits, and open items reconciling to the ledger |

## How it is built

- **Stack:** TypeScript, NestJS 12 and Prisma 7 on PostgreSQL 16 (`apps/api`). Vitest for tests.
- **Review UI:** React and Vite (`apps/web`), with no UI libraries. It is a thin layer over the same services
  the CLI uses (`/api/*`). There is no login: it assumes one trusted user (see the design document).
- **Pipeline** (one database transaction per import run):

  ```
  parse → stage (lineage) → validate (resolve versions) → book invoices → book payments → issues
  ```

- **Traceability:** every journal line points to its source row, and from there to the source file (hash,
  line, raw text) and the run. The journal is append-only, and every entry balances (enforced by the
  database).

The details are in the documents below.

| Document | |
|---|---|
| [Customer document](docs/customer-document.md) | Press release and FAQ, written before building |
| [Design document](docs/design-document.md) | Data model, pipeline, alternatives rejected, what changes as the customer grows |
| [Accounting rules](docs/accounting-rules.md) | The approved booking rules, with evidence from the data |
| [Decision log](docs/decision-log.md) | Every significant decision in order, including mistakes and how they were fixed |
| [Agent log](docs/agent-log.md) | How AI agents were used, what they got wrong, how it was caught |
| [Results](docs/results.md) | The numbers |

## Customer data

- `export/` is the customer's export, unchanged. It is mounted read-only into the container and never
  copied into the image.
- The application makes no calls to external services or AI models at runtime.
- `docs/results.md` contains no customer names, e-mails or IBANs (a test enforces this). CSV lists with names
  are written only to the git-ignored `reports/` directory.
- During development the export was shared with an AI coding assistant; see decision log D-005.

## Local development (without Docker for the app)

Requires Node 22. Postgres still runs in Docker.

```bash
npm install
npm run db:up
npm run migrate
npm run ingest -- export
npm test
npm run dev:api          # API on :3000
npm run dev:web          # UI on :5173 (proxies /api to :3000)
```
