-- Sites verifies the ChatGPT identity before dispatching to the Worker.
-- A subject is site-specific and stable even if the account's email changes.
ALTER TABLE accounts ADD COLUMN subject TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX active_subject ON accounts(subject) WHERE active=1 AND subject IS NOT NULL;
--> statement-breakpoint
ALTER TABLE applications ADD COLUMN subject TEXT;
--> statement-breakpoint
CREATE INDEX applicant_status ON applications (subject, status, submitted);
--> statement-breakpoint
CREATE INDEX valid_invites ON invitations (expires, consumed, revoked);
