-- AlterTable
ALTER TABLE "journal_line" ADD COLUMN     "document_no" TEXT;

-- CreateIndex
CREATE INDEX "journal_line_document_no_idx" ON "journal_line"("document_no");
