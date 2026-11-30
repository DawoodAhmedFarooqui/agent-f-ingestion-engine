-- 001: import lineage, issues and decisions.
-- Every later table (staged rows, journal lines, matches) references source_row.id,
-- so any booked number can be traced to a file hash and a line number.

-- Evidence tables are append-only: this trigger rejects UPDATE and DELETE.
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: rows are immutable evidence', TG_OP, TG_TABLE_NAME;
END;
$$;

-- One row per execution of the ingestion command.
CREATE TABLE import_run (
  id           bigserial PRIMARY KEY,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  command      text NOT NULL,
  error        text,
  CHECK ((status = 'running') = (finished_at IS NULL))
);

-- Each distinct file received, identified by content hash. The same bytes loaded
-- twice are the same source_file; the delta export is a new one.
CREATE TABLE source_file (
  id                  bigserial PRIMARY KEY,
  sha256              text NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  file_name           text NOT NULL,
  file_kind           text NOT NULL CHECK (file_kind IN
                        ('partners', 'invoices', 'bank_transactions', 'fx_rates', 'chart_of_accounts')),
  byte_size           bigint NOT NULL CHECK (byte_size >= 0),
  encoding            text NOT NULL,
  first_import_run_id bigint NOT NULL REFERENCES import_run(id),
  received_at         timestamptz NOT NULL DEFAULT now()
);

-- Every physical row exactly as received (decoded text), including the header row.
-- row_number: 1-based line number for CSV files, 1-based array position for JSON records.
CREATE TABLE source_row (
  id             bigserial PRIMARY KEY,
  source_file_id bigint NOT NULL REFERENCES source_file(id),
  row_number     integer NOT NULL CHECK (row_number >= 1),
  raw_text       text NOT NULL,
  UNIQUE (source_file_id, row_number)
);

CREATE TRIGGER source_file_immutable BEFORE UPDATE OR DELETE ON source_file
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER source_row_immutable BEFORE UPDATE OR DELETE ON source_row
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Something a rule found. The fingerprint is deterministic (rule + entity + relevant facts),
-- so re-running the same checks updates last_seen_run_id instead of creating a duplicate,
-- and decisions attached to the issue survive re-runs and later exports.
CREATE TABLE issue (
  id                 bigserial PRIMARY KEY,
  fingerprint        text NOT NULL UNIQUE,
  rule_id            text NOT NULL,
  severity           text NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
  entity_type        text NOT NULL,
  entity_key         text NOT NULL,
  message            text NOT NULL,
  details            jsonb NOT NULL DEFAULT '{}'::jsonb,
  first_seen_run_id  bigint NOT NULL REFERENCES import_run(id),
  last_seen_run_id   bigint NOT NULL REFERENCES import_run(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX issue_entity_idx ON issue (entity_type, entity_key);
CREATE INDEX issue_rule_idx ON issue (rule_id);

-- The exact source rows behind an issue.
CREATE TABLE issue_source_row (
  issue_id      bigint NOT NULL REFERENCES issue(id),
  source_row_id bigint NOT NULL REFERENCES source_row(id),
  PRIMARY KEY (issue_id, source_row_id)
);

-- The finance lead's answer to an issue. Decisions are never deleted; withdrawing one sets
-- withdrawn_at, and a new decision can then be recorded. At most one active decision per issue.
CREATE TABLE decision (
  id               bigserial PRIMARY KEY,
  issue_id         bigint NOT NULL REFERENCES issue(id),
  decision_type    text NOT NULL,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason           text NOT NULL,
  decided_by       text NOT NULL,
  decided_at       timestamptz NOT NULL DEFAULT now(),
  withdrawn_at     timestamptz,
  withdrawn_by     text,
  withdrawn_reason text,
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL)),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_reason IS NULL))
);
CREATE UNIQUE INDEX decision_one_active_per_issue ON decision (issue_id) WHERE withdrawn_at IS NULL;
