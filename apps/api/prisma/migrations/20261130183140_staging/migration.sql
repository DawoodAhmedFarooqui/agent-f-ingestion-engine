-- AlterTable
ALTER TABLE "import_run" ADD COLUMN     "summary" JSONB;

-- CreateTable
CREATE TABLE "stg_partner" (
    "id" BIGSERIAL NOT NULL,
    "source_row_id" BIGINT NOT NULL,
    "partner_no" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_was_trimmed" BOOLEAN NOT NULL,
    "type" TEXT NOT NULL,
    "country" TEXT,
    "vat_id" TEXT,
    "iban" TEXT,
    "email" TEXT,
    "contact_person" TEXT,
    "city" TEXT,
    "created_date" DATE NOT NULL,

    CONSTRAINT "stg_partner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stg_invoice" (
    "id" BIGSERIAL NOT NULL,
    "source_row_id" BIGINT NOT NULL,
    "invoice_no" TEXT NOT NULL,
    "partner_no" TEXT NOT NULL,
    "invoice_date" DATE NOT NULL,
    "invoice_date_format" TEXT NOT NULL,
    "due_date" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "net_cents" BIGINT NOT NULL,
    "vat_rate_percent" INTEGER NOT NULL,
    "vat_cents" BIGINT NOT NULL,
    "gross_cents" BIGINT NOT NULL,
    "kind" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "stg_invoice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stg_bank_statement" (
    "id" BIGSERIAL NOT NULL,
    "source_file_id" BIGINT NOT NULL,
    "account_iban" TEXT NOT NULL,
    "currency" TEXT NOT NULL,

    CONSTRAINT "stg_bank_statement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stg_bank_transaction" (
    "id" BIGSERIAL NOT NULL,
    "source_row_id" BIGINT NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "booking_date" DATE NOT NULL,
    "value_date" DATE NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "counterparty_name" TEXT NOT NULL,
    "counterparty_iban" TEXT,
    "reference" TEXT NOT NULL,

    CONSTRAINT "stg_bank_transaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stg_fx_rate" (
    "id" BIGSERIAL NOT NULL,
    "source_row_id" BIGINT NOT NULL,
    "date" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "rate_per_eur_scaled" BIGINT NOT NULL,

    CONSTRAINT "stg_fx_rate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stg_account" (
    "id" BIGSERIAL NOT NULL,
    "source_row_id" BIGINT NOT NULL,
    "account" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,

    CONSTRAINT "stg_account_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stg_partner_source_row_id_key" ON "stg_partner"("source_row_id");

-- CreateIndex
CREATE INDEX "stg_partner_partner_no_idx" ON "stg_partner"("partner_no");

-- CreateIndex
CREATE UNIQUE INDEX "stg_invoice_source_row_id_key" ON "stg_invoice"("source_row_id");

-- CreateIndex
CREATE INDEX "stg_invoice_invoice_no_idx" ON "stg_invoice"("invoice_no");

-- CreateIndex
CREATE INDEX "stg_invoice_partner_no_idx" ON "stg_invoice"("partner_no");

-- CreateIndex
CREATE UNIQUE INDEX "stg_bank_statement_source_file_id_key" ON "stg_bank_statement"("source_file_id");

-- CreateIndex
CREATE UNIQUE INDEX "stg_bank_transaction_source_row_id_key" ON "stg_bank_transaction"("source_row_id");

-- CreateIndex
CREATE INDEX "stg_bank_transaction_transaction_id_idx" ON "stg_bank_transaction"("transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "stg_fx_rate_source_row_id_key" ON "stg_fx_rate"("source_row_id");

-- CreateIndex
CREATE INDEX "stg_fx_rate_currency_date_idx" ON "stg_fx_rate"("currency", "date");

-- CreateIndex
CREATE UNIQUE INDEX "stg_account_source_row_id_key" ON "stg_account"("source_row_id");

-- CreateIndex
CREATE INDEX "stg_account_account_idx" ON "stg_account"("account");

-- AddForeignKey
ALTER TABLE "stg_partner" ADD CONSTRAINT "stg_partner_source_row_id_fkey" FOREIGN KEY ("source_row_id") REFERENCES "source_row"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stg_invoice" ADD CONSTRAINT "stg_invoice_source_row_id_fkey" FOREIGN KEY ("source_row_id") REFERENCES "source_row"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stg_bank_statement" ADD CONSTRAINT "stg_bank_statement_source_file_id_fkey" FOREIGN KEY ("source_file_id") REFERENCES "source_file"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stg_bank_transaction" ADD CONSTRAINT "stg_bank_transaction_source_row_id_fkey" FOREIGN KEY ("source_row_id") REFERENCES "source_row"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stg_fx_rate" ADD CONSTRAINT "stg_fx_rate_source_row_id_fkey" FOREIGN KEY ("source_row_id") REFERENCES "source_row"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "stg_account" ADD CONSTRAINT "stg_account_source_row_id_fkey" FOREIGN KEY ("source_row_id") REFERENCES "source_row"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Added by hand (Prisma's schema language cannot express triggers):
-- staging rows are typed copies of immutable source rows, so they are append-only too.
CREATE TRIGGER stg_partner_immutable BEFORE UPDATE OR DELETE ON stg_partner
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER stg_invoice_immutable BEFORE UPDATE OR DELETE ON stg_invoice
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER stg_bank_statement_immutable BEFORE UPDATE OR DELETE ON stg_bank_statement
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER stg_bank_transaction_immutable BEFORE UPDATE OR DELETE ON stg_bank_transaction
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER stg_fx_rate_immutable BEFORE UPDATE OR DELETE ON stg_fx_rate
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER stg_account_immutable BEFORE UPDATE OR DELETE ON stg_account
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
