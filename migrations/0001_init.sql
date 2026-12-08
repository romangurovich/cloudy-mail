-- Cloudy Mail schema: inbound + outbound messages, drafts, threads and attachments.
-- Message bodies live here; raw .eml files and attachment bytes live in R2.

CREATE TABLE messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  folder          TEXT    NOT NULL CHECK (folder IN ('inbox', 'sent', 'drafts', 'archive', 'trash')),
  direction       TEXT    NOT NULL CHECK (direction IN ('in', 'out')),
  status          TEXT    NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'failed', 'draft')),
  thread_id       TEXT    NOT NULL,
  message_id      TEXT,             -- RFC 5322 Message-ID, without angle brackets
  in_reply_to     TEXT,             -- without angle brackets
  refs            TEXT,             -- space-separated Message-IDs, without angle brackets
  from_addr       TEXT,
  from_name       TEXT,
  to_addrs        TEXT,             -- comma-separated
  cc_addrs        TEXT,
  bcc_addrs       TEXT,
  reply_to        TEXT,
  subject         TEXT    NOT NULL DEFAULT '',
  snippet         TEXT    NOT NULL DEFAULT '',
  markdown        TEXT,             -- source of outbound mail written in the composer
  text_body       TEXT,
  html_body       TEXT,
  raw_key         TEXT,             -- R2 key of the original .eml (inbound)
  has_attachments INTEGER NOT NULL DEFAULT 0,
  is_read         INTEGER NOT NULL DEFAULT 1,
  is_starred      INTEGER NOT NULL DEFAULT 0,
  sent_by         TEXT,
  error_code      TEXT,
  error_message   TEXT,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX messages_folder_id ON messages (folder, id DESC);
CREATE INDEX messages_thread    ON messages (thread_id, id);
CREATE INDEX messages_msgid     ON messages (message_id);
-- Email Routing may redeliver; this makes inbound storage idempotent.
CREATE UNIQUE INDEX messages_inbound_unique ON messages (message_id) WHERE direction = 'in';

CREATE TABLE attachments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id   INTEGER NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  r2_key       TEXT    NOT NULL,
  filename     TEXT    NOT NULL,
  content_type TEXT    NOT NULL DEFAULT 'application/octet-stream',
  size         INTEGER NOT NULL DEFAULT 0,
  disposition  TEXT    NOT NULL DEFAULT 'attachment' CHECK (disposition IN ('attachment', 'inline')),
  content_id   TEXT,
  created_at   TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX attachments_message ON attachments (message_id);
