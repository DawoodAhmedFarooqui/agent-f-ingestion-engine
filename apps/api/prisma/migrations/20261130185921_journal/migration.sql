-- CreateTable
CREATE TABLE "journal_entry" (
    "id" BIGSERIAL NOT NULL,
    "entry_type" TEXT NOT NULL,
    "document_no" TEXT NOT NULL,
    "partner_no" TEXT,
    "posting_date" DATE NOT NULL,
    "document_date" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "source_row_id" BIGINT NOT NULL,
    "booked_in_run_id" BIGINT NOT NULL,
    "reverses_entry_id" BIGINT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_line" (
    "id" BIGSERIAL NOT NULL,
    "entry_id" BIGINT NOT NULL,
    "line_no" INTEGER NOT NULL,
    "account" TEXT NOT NULL,
    "debit_cents" BIGINT NOT NULL DEFAULT 0,
    "credit_cents" BIGINT NOT NULL DEFAULT 0,
    "partner_no" TEXT,
    "currency" TEXT NOT NULL,
    "original_cents" BIGINT,
    "fx_rate_scaled" BIGINT,
    "fx_rate_date" DATE,
    "rule_note" TEXT NOT NULL,

    CONSTRAINT "journal_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "journal_entry_reverses_entry_id_key" ON "journal_entry"("reverses_entry_id");

-- CreateIndex
CREATE INDEX "journal_entry_document_no_idx" ON "journal_entry"("document_no");

-- CreateIndex
CREATE INDEX "journal_entry_posting_date_idx" ON "journal_entry"("posting_date");

-- CreateIndex
CREATE INDEX "journal_line_account_idx" ON "journal_line"("account");

-- CreateIndex
CREATE INDEX "journal_line_partner_no_idx" ON "journal_line"("partner_no");

-- CreateIndex
CREATE UNIQUE INDEX "journal_line_entry_id_line_no_key" ON "journal_line"("entry_id", "line_no");

-- AddForeignKey
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_source_row_id_fkey" FOREIGN KEY ("source_row_id") REFERENCES "source_row"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_booked_in_run_id_fkey" FOREIGN KEY ("booked_in_run_id") REFERENCES "import_run"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "journal_entry" ADD CONSTRAINT "journal_entry_reverses_entry_id_fkey" FOREIGN KEY ("reverses_entry_id") REFERENCES "journal_entry"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "journal_entry"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- ---------------------------------------------------------------------------------------------
-- Added by hand: rules Prisma's schema language cannot express.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE journal_entry ADD CONSTRAINT journal_entry_type_check
  CHECK (entry_type IN ('invoice', 'credit_note', 'reversal'));
ALTER TABLE journal_entry ADD CONSTRAINT journal_entry_reversal_check
  CHECK ((entry_type = 'reversal') = (reverses_entry_id IS NOT NULL));
ALTER TABLE journal_line ADD CONSTRAINT journal_line_amount_check
  CHECK (debit_cents >= 0 AND credit_cents >= 0 AND (debit_cents > 0) <> (credit_cents > 0));
ALTER TABLE journal_line ADD CONSTRAINT journal_line_line_no_check CHECK (line_no >= 1);

-- The journal is append-only: corrections are reversal entries, never edits or deletes.
CREATE TRIGGER journal_entry_immutable BEFORE UPDATE OR DELETE ON journal_entry
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_line_immutable BEFORE UPDATE OR DELETE ON journal_line
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Every entry must have at least two lines and balance (sum of debits = sum of credits).
-- Deferred to commit time, so an entry and its lines can be inserted in any order within a
-- transaction; an unbalanced entry makes the whole transaction fail.
CREATE FUNCTION check_journal_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target bigint := CASE WHEN TG_TABLE_NAME = 'journal_entry' THEN NEW.id ELSE NEW.entry_id END;
  n integer;
  d numeric;
  c numeric;
BEGIN
  SELECT count(*), coalesce(sum(debit_cents), 0), coalesce(sum(credit_cents), 0)
    INTO n, d, c FROM journal_line WHERE entry_id = target;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'journal entry % is not balanced: % lines, debits % cents, credits % cents', target, n, d, c;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER journal_entry_balanced AFTER INSERT ON journal_entry
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_entry_balanced();
CREATE CONSTRAINT TRIGGER journal_line_balanced AFTER INSERT ON journal_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_entry_balanced();
