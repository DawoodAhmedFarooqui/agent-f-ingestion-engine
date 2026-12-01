#!/bin/sh
# What `docker compose up` runs: migrate, load the first export, then the delta a month later,
# print the report with its self-checks, then serve the API. Safe to run again: known files are skipped.
set -e
echo "== 1/5 Database migrations"
npm run --silent migrate
echo "== 2/5 First export"
npm run --silent ingest -- export/chart_of_accounts.csv export/partners.csv export/fx_rates.csv export/invoices.csv export/bank_transactions.json
echo "== 3/5 Delta export (a month later)"
npm run --silent ingest -- export/invoices_delta_2026-10-31.csv
echo "== 4/5 Report and self-checks"
npm run --silent report
echo "== 5/5 Review UI and API: http://localhost:${API_PORT:-3000}  (GET /health). Also try:"
echo "   docker compose exec app npm run trace -- RE-2026-00194"
echo "   docker compose exec app npm run issues -- --severity error"
exec node apps/api/dist/main.js
