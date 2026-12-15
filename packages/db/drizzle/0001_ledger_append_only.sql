-- The DKP ledger is append-only: corrections are new reversing rows.
CREATE OR REPLACE FUNCTION dkp_ledger_block_changes() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'dkp_ledger is append-only; add a reversal entry instead';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER dkp_ledger_no_update_delete
  BEFORE UPDATE OR DELETE ON dkp_ledger
  FOR EACH ROW EXECUTE FUNCTION dkp_ledger_block_changes();
