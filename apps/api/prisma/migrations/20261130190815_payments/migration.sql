-- This is an empty migration.
-- Added by hand: payments, bank fees and refunds are journal entries too (S6).
ALTER TABLE journal_entry DROP CONSTRAINT journal_entry_type_check;
ALTER TABLE journal_entry ADD CONSTRAINT journal_entry_type_check
  CHECK (entry_type IN ('invoice', 'credit_note', 'reversal', 'payment', 'bank_fee', 'refund'));
