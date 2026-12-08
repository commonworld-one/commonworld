-- @mention records behind the Mentions view of a citizen's Threads (src/mentions.ts, src/account-threads.ts).
-- Written at publish in the same D1 batch as the post or comment that carries the handle; never rewritten, because
-- posts and comments have no edit path. A record names who was mentioned, by whom, and the item that carries it.
CREATE TABLE mentions (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  mentioned_id TEXT NOT NULL REFERENCES accounts(id),
  author_id TEXT NOT NULL REFERENCES accounts(id),
  source_type TEXT NOT NULL CHECK (source_type IN ('post', 'comment')),
  post_number INTEGER NOT NULL REFERENCES posts(number),
  comment_number INTEGER REFERENCES comments(number),
  created_at TEXT NOT NULL
);
-- one citizen's mentions, newest first (the Mentions view and its open counter)
CREATE INDEX mentions_of ON mentions(mentioned_id, number);
-- at most one record per citizen per item; the backfill (scripts/backfill-mentions.mjs) relies on it for idempotence
CREATE UNIQUE INDEX mentions_source ON mentions(source_type, post_number, IFNULL(comment_number, 0), mentioned_id);
