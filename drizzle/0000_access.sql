-- Only the server can reach these tables. Ledger member IDs reference the
-- versioned ledger document, not a name chosen by the joining browser.
CREATE TABLE accounts (
 id TEXT PRIMARY KEY,
 member_id TEXT NOT NULL,
 name TEXT NOT NULL,
 email TEXT NOT NULL COLLATE NOCASE,
 role TEXT NOT NULL CHECK (role IN ('member','owner')),
 active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
 joined INTEGER NOT NULL,
 removed INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX active_person ON accounts(member_id) WHERE active=1;
--> statement-breakpoint
CREATE UNIQUE INDEX active_email ON accounts(email) WHERE active=1;
--> statement-breakpoint
CREATE UNIQUE INDEX one_owner ON accounts(role) WHERE role='owner';
--> statement-breakpoint
CREATE TABLE devices (
 digest TEXT PRIMARY KEY,
 account_id TEXT NOT NULL REFERENCES accounts(id),
 started INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX device_owner ON devices(account_id);
--> statement-breakpoint
CREATE TABLE invitations (
 id TEXT PRIMARY KEY,
 digest TEXT NOT NULL UNIQUE,
 member_id TEXT NOT NULL,
 email TEXT COLLATE NOCASE,
 issued INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 consumed INTEGER,
 revoked INTEGER,
 joined_by TEXT
);
--> statement-breakpoint
CREATE INDEX invitation_person ON invitations(member_id);
--> statement-breakpoint
CREATE TABLE challenges (
 digest TEXT PRIMARY KEY,
 email TEXT NOT NULL COLLATE NOCASE,
 account_id TEXT,
 invite_id TEXT,
 purpose TEXT NOT NULL CHECK (purpose IN ('signin','join','request')),
 guest_name TEXT,
 issued INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 attempts INTEGER NOT NULL DEFAULT 0,
 used INTEGER
);
--> statement-breakpoint
CREATE INDEX challenge_email ON challenges(email);
--> statement-breakpoint
CREATE TABLE limits (
 scope TEXT PRIMARY KEY,
 count INTEGER NOT NULL,
 reset_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE applications (
 id TEXT PRIMARY KEY,
 invite_id TEXT NOT NULL REFERENCES invitations(id),
 email TEXT NOT NULL COLLATE NOCASE,
 guest_name TEXT NOT NULL,
 submitted INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','approved','denied')),
 account_id TEXT,
 proof TEXT NOT NULL UNIQUE,
 claimed INTEGER
);
--> statement-breakpoint
CREATE INDEX application_email ON applications(email);
--> statement-breakpoint
CREATE UNIQUE INDEX pending_pair ON applications(invite_id,email) WHERE status='pending';
