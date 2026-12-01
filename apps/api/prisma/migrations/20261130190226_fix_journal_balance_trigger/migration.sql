-- Fix for 20261130185921_journal: check_journal_entry_balanced() referenced NEW.id and NEW.entry_id in
-- one CASE expression. PL/pgSQL resolves every record field of an expression when it is prepared, so
-- firing on journal_entry failed with 'record "new" has no field "entry_id"', and no entry could ever
-- be committed. Each table's field is now read in its own statement; the balance check itself is
-- unchanged and lives in assert_journal_entry_balanced().

CREATE FUNCTION assert_journal_entry_balanced(target bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  n integer;
  d numeric;
  c numeric;
BEGIN
  SELECT count(*), coalesce(sum(debit_cents), 0), coalesce(sum(credit_cents), 0)
    INTO n, d, c FROM journal_line WHERE entry_id = target;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'journal entry % is not balanced: % lines, debits % cents, credits % cents', target, n, d, c;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION check_journal_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'journal_entry' THEN
    PERFORM assert_journal_entry_balanced(NEW.id);
  ELSE
    PERFORM assert_journal_entry_balanced(NEW.entry_id);
  END IF;
  RETURN NULL;
END;
$$;
