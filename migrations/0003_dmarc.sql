-- Email Routing's DMARC verdict on the From address: 'pass', 'fail' or 'none'. NULL if it isn't known, as
-- for everything stored before this.
ALTER TABLE messages ADD COLUMN dmarc TEXT;
