# Project context

Take-home case study for Agent F (Berlin): build the first version of an ingestion engine that migrates
Nordlicht Werkzeuge GmbH's old accounting export into new books. Full brief: `brief/case-study.html`;
data description: `export/README.md`. Time box: 2–3 days.

## Confirmed decisions
- Stack (matches Agent F's job posting): TypeScript, Node.js (`apps/api`), React + Vite (`apps/web`),
  PostgreSQL 16 via Docker Compose. npm workspaces.
- Backend: NestJS 12 + Prisma 7 (Prisma Migrate; rules Prisma cannot express live in migration SQL), Vitest,
  no job queue (one synchronous, all-or-nothing run per `ingest`). See docs/decision-log.md.
- One command: `docker compose up --build`. Tests: `docker compose run --rm app npm test` (or `npm test` locally).
- Shell steps that edit files and then run migrations use `set -e` (D-036). Never edit an applied migration.

## Constraints from the brief
- `export/` is customer data (names, e-mails, IBANs): never send it to external services; decide explicitly what a model may see.
- Must run from a clean checkout with one documented command; tests included.
- Hand-ins live in `docs/`: customer document (write before building), design doc, decision log, agent log, results.
- A second export (`invoices_delta_2026-10-31.csv`) must load after the first: ingestion must be re-runnable.
- Every booked number must be traceable to its source row.
