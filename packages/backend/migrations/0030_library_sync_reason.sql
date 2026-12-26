-- Existing Workers can continue writing the original account columns.
ALTER TABLE library_accounts ADD COLUMN last_sync_reason TEXT;
