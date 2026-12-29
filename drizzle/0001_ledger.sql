-- Revision 1 is the protected, original ledger. Older edits retain their
-- request receipts after their snapshot payloads leave the undo window.
CREATE TABLE ledger_revisions (
  rev INTEGER PRIMARY KEY CHECK (rev > 0),
  data TEXT,
  owners TEXT,
  media TEXT,
  actor_id TEXT,
  request_id TEXT,
  request_hash TEXT,
  author TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK (
    (rev = 1 AND actor_id IS NULL AND request_id IS NULL AND request_hash IS NULL)
    OR (rev > 1 AND actor_id IS NOT NULL AND request_id IS NOT NULL AND request_hash IS NOT NULL)
  ),
  CHECK (
    (rev > 1 AND data IS NULL AND owners IS NULL AND media IS NULL)
    OR (data IS NOT NULL AND owners IS NOT NULL AND media IS NOT NULL
      AND json_valid(data) AND json_valid(owners) AND json_valid(media))
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX ledger_request_once ON ledger_revisions (actor_id, request_id);
