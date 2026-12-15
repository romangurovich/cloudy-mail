-- A redelivery is now recognised by its Message-ID and its contents together. With the Message-ID alone,
-- anyone who knew one could send other mail under it first, and the real message was skipped.
-- Messages stored before this have no fingerprint, and are never taken for a redelivery.
ALTER TABLE messages ADD COLUMN fingerprint TEXT;

DROP INDEX messages_inbound_unique;
CREATE UNIQUE INDEX messages_inbound_unique ON messages (message_id, fingerprint) WHERE direction = 'in';
