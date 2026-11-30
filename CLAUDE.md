# Project context

Take-home case study for Agent F (Berlin): build the first version of an ingestion engine that migrates
Nordlicht Werkzeuge GmbH's old accounting export into new books. Full brief: `brief/case-study.html`;
data description: `export/README.md`. Time box: 2–3 days.

## Confirmed decisions
- Stack (matches Agent F's job posting): TypeScript, Node.js (`apps/api`), React + Vite (`apps/web`),
  PostgreSQL 16 via Docker Compose. npm workspaces.
- Not yet chosen: test framework, migration tool, job queue.

## Constraints from the brief
- `export/` is customer data (names, e-mails, IBANs): never send it to external services; decide explicitly what a model may see.
- Must run from a clean checkout with one documented command; tests included.
- Hand-ins live in `docs/`: customer document (write before building), design doc, decision log, agent log, results.
- A second export (`invoices_delta_2026-10-31.csv`) must load after the first: ingestion must be re-runnable.
- Every booked number must be traceable to its source row.
