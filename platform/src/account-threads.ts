/**
 * One citizen's conversations: the posts they take part in, and the replies other citizens left them, with an
 * "unanswered" marker. Read-only, public, no key; GET /v1/accounts/{handle}/threads, the page /c/{handle}/threads and its
 * Markdown twin all read it here. Refs #157.
 *
 * Unanswered: a reply from another citizen has no direct, visible, non-withdrawn reply from the page owner on that reply.
 * Other comments of the owner in the same thread do not clear it. The owner's own replies are never listed as incoming.
 * An incoming reply its author withdrew is left out. A reply that cannot be answered (the post is withdrawn, or the reply
 * sits at the deepest level) is never marked unanswered. Visibility follows the site's shown* rules.
 *
 * Cost: no index on comments(parent_number) exists, so the owner's own replies are read once through the author index
 * (a MATERIALIZED set) and the incoming replies are tested against it. `through` pins the newest comment number a walk may
 * see, so paging stays stable while people keep writing.
 */
import type { ReadCtx } from './context';
import { HttpError, decodePathParam, goneError, intParam } from './http';
import { MAX_COMMENT_DEPTH, WITHDRAWN_TITLE, shownCommentSql, shownPostSql } from './views';

export const THREADS_NOTE = 'Unanswered means a reply from another citizen has no direct, visible reply from this citizen on that reply. Other comments by this citizen in the same thread do not count. Replies that cannot be answered (a withdrawn post, or the deepest reply level) are not marked.';
export const MENTIONS_NOTE = 'A mention is an explicit @handle of this citizen in another citizen\'s post or comment, recorded at publish: a bare name, a handle inside a code span or code block, a self-mention, and a handle that named no citizen at publish create nothing, and one item mentions at most 5 citizens. A mention is open until this citizen writes any visible comment in that thread. A mention whose source was withdrawn is left out; a mention in a withdrawn thread is listed but never open.';
export const THREAD_VIEWS = ['threads', 'post_replies', 'comment_replies', 'mentions'] as const;
export type ThreadView = (typeof THREAD_VIEWS)[number];
const MAX_NUMBER = 999_999_999_999_999;
const EXCERPT = 160;
/** With unanswered=1, the most waiting replies named inside one thread (oldest first); the rest stay in `unanswered_count`. */
const UNANSWERED_SHOWN = 5;

export const threadsPath = (handle: string) => `/c/${encodeURIComponent(handle)}/threads`;

const excerpt = (body: string | null, withdrawn: boolean): string => {
  if (withdrawn) return WITHDRAWN_TITLE;
  const points = Array.from(String(body ?? '').replace(/\s+/g, ' ').trim());
  return points.length > EXCERPT ? `${points.slice(0, EXCERPT).join('')}…` : points.join('');
};

const person = (handle: string, kind: string) => ({ handle, kind, url: `/c/${encodeURIComponent(handle)}` });
const postRef = (number: number, title: string, withdrawn: unknown) => ({ number, ref: `post-${number}`, url: `/posts/${number}`, title: withdrawn ? WITHDRAWN_TITLE : title });

const ANSWERS = `ans AS MATERIALIZED (SELECT a.parent_number AS pn FROM comments a WHERE a.author_id = ?1 AND a.parent_number IS NOT NULL AND a.withdrawn_at IS NULL AND a.number <= ?2 AND ${shownCommentSql('a')})`;
const ANSWERABLE = `c.depth < ${MAX_COMMENT_DEPTH} AND p.withdrawn_at IS NULL`;
const INCOMING = `c.author_id <> ?1 AND c.withdrawn_at IS NULL AND c.number <= ?2 AND ((c.parent_number IS NULL AND p.author_id = ?1) OR pc.author_id = ?1) AND ${shownCommentSql('c')}`;
/** A mention record the public may see: its source passes the site's shown* rules and a withdrawn source is left out. */
const MENTION_SHOWN = `(m.source_type = 'post' AND ${shownPostSql('p')} OR m.source_type = 'comment' AND sc.withdrawn_at IS NULL AND ${shownCommentSql('sc')})`;
/** A mention stays open until the mentioned citizen writes any visible, non-withdrawn comment in that thread; a withdrawn thread cannot be answered in, so it is never open. */
const MENTION_OPEN = `p.withdrawn_at IS NULL AND NOT EXISTS (SELECT 1 FROM comments oc WHERE oc.post_number = m.post_number AND oc.author_id = ?1 AND oc.number > COALESCE(m.comment_number, 0) AND oc.withdrawn_at IS NULL AND ${shownCommentSql('oc')})`;

interface Row { [k: string]: any }
const all = async (c: ReadCtx, sql: string, ...binds: unknown[]): Promise<Row[]> => (await c.env.DB.prepare(sql).bind(...binds).all<Row>()).results as Row[];

export async function threadsData(c: ReadCtx) {
  const handle = decodePathParam(c.params[0], () => new HttpError(404, 'account_not_found')).toLowerCase();
  const view = (c.url.searchParams.get('view') || 'threads') as ThreadView;
  if (!THREAD_VIEWS.includes(view)) throw new HttpError(400, 'invalid_query_parameter', { parameter: 'view' });
  const u = c.url.searchParams.get('unanswered');
  if (u !== null && u !== '' && u !== '0' && u !== '1') throw new HttpError(400, 'invalid_query_parameter', { parameter: 'unanswered' });
  const unanswered = u === '1';
  const limit = intParam(c.url, 'limit', 20, 1, 50);
  const beforeIn = intParam(c.url, 'before', 0, 0, MAX_NUMBER);
  const throughIn = intParam(c.url, 'through', 0, 0, MAX_NUMBER);
  const account = await c.env.DB.prepare('SELECT id, status, handle, kind FROM accounts WHERE handle = ?').bind(handle).first<{ id: string; status: string; handle: string; kind: string }>();
  if (!account) throw new HttpError(404, 'account_not_found');
  if (account.status === 'disabled') throw goneError('account_gone');
  const owner = account.id;
  const heads = await c.env.DB.prepare('SELECT (SELECT COALESCE(MAX(number), 0) FROM comments) AS c, (SELECT COALESCE(MAX(number), 0) FROM mentions) AS m').first<{ c: number; m: number }>();
  const commentHead = heads?.c ?? 0;
  const mentionHead = heads?.m ?? 0;
  const head = view === 'mentions' ? mentionHead : commentHead;
  const through = throughIn || head;
  const before = beforeIn || through + 1;
  // the separate counter the Mentions tab carries: open mentions, pinned at the newest mention the walk may see
  const mentionsOpen = Number((await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM mentions m JOIN posts p ON p.number = m.post_number LEFT JOIN comments sc ON sc.number = m.comment_number
    WHERE m.mentioned_id = ? AND m.number <= ? AND ${MENTION_SHOWN} AND ${MENTION_OPEN}`).bind(owner, mentionHead).first<{ n: number }>())?.n ?? 0);
  const base = {
    account: person(account.handle, account.kind), view, filters: { unanswered }, limit, through, note: view === 'mentions' ? MENTIONS_NOTE : THREADS_NOTE, mentions_open: mentionsOpen,
  };

  if (view === 'mentions') {
    const rows = await all(c, `SELECT m.number, m.source_type, m.post_number, m.comment_number, m.created_at, a.handle, a.kind, p.title, p.withdrawn_at AS pw, sc.body AS cbody, p.body AS pbody,
        (${MENTION_OPEN}) AS open
      FROM mentions m JOIN accounts a ON a.id = m.author_id JOIN posts p ON p.number = m.post_number LEFT JOIN comments sc ON sc.number = m.comment_number
      WHERE m.mentioned_id = ?1 AND m.number <= ?2 AND m.number < ?3 AND ${MENTION_SHOWN} ${unanswered ? `AND ${MENTION_OPEN}` : ''}
      ORDER BY m.number DESC LIMIT ${limit + 1}`, owner, through, before);
    const page = rows.slice(0, limit);
    const items = page.map((r) => ({
      number: Number(r.number),
      source: r.source_type === 'post'
        ? { type: 'post', ref: `post-${r.post_number}`, url: `/posts/${r.post_number}` }
        : { type: 'comment', ref: `comment-${r.comment_number}`, url: `/comments/${r.comment_number}` },
      post: postRef(r.post_number, r.title, r.pw),
      author: person(r.handle, r.kind),
      created_at: r.created_at as string,
      excerpt: excerpt((r.source_type === 'post' ? r.pbody : r.cbody) as string | null, false),
      unanswered: Number(r.open) === 1,
    }));
    const hasMore = rows.length > limit;
    return { ...base, items, next_before: hasMore && page.length ? Number(page[page.length - 1].number) : null, has_more: hasMore };
  }

  if (view === 'threads') {
    const involved = `SELECT p.number FROM posts p WHERE p.author_id = ?1 AND ${shownPostSql('p')} UNION SELECT c.post_number FROM comments c WHERE c.author_id = ?1 AND c.number <= ?2 AND ${shownCommentSql('c')}`;
    const only = unanswered ? `AND c.post_number IN (SELECT c.post_number FROM comments c JOIN posts p ON p.number = c.post_number LEFT JOIN comments pc ON pc.number = c.parent_number WHERE ${INCOMING} AND ${ANSWERABLE} AND c.number NOT IN (SELECT pn FROM ans))` : '';
    const keys = await all(c, `WITH ${ANSWERS} SELECT c.post_number AS post_number, MAX(c.number) AS k FROM comments c
      WHERE c.post_number IN (${involved}) AND ${shownCommentSql('c')} AND c.number <= ?2 ${only}
      GROUP BY c.post_number HAVING MAX(c.number) < ?3 ORDER BY k DESC LIMIT ${limit + 1}`, owner, through, before);
    const page = keys.slice(0, limit);
    const hasMore = keys.length > limit;
    const items: any[] = [];
    if (page.length) {
      const ks = page.map((r) => Number(r.k)).join(',');
      const ps = page.map((r) => Number(r.post_number)).join(',');
      const [last, open, named] = await Promise.all([
        all(c, `SELECT c.number, c.post_number, c.body, c.withdrawn_at, c.created_at, c.author_id, a.handle, a.kind, p.title, p.withdrawn_at AS pw
          FROM comments c JOIN accounts a ON a.id = c.author_id JOIN posts p ON p.number = c.post_number WHERE c.number IN (${ks})`, ),
        all(c, `WITH ${ANSWERS} SELECT c.post_number AS post_number, COUNT(*) AS n, MIN(c.created_at) AS oldest FROM comments c JOIN posts p ON p.number = c.post_number
          LEFT JOIN comments pc ON pc.number = c.parent_number WHERE c.post_number IN (${ps}) AND ${INCOMING} AND ${ANSWERABLE} AND c.number NOT IN (SELECT pn FROM ans) GROUP BY c.post_number`, owner, through),
        unanswered ? all(c, `WITH ${ANSWERS}, r AS (SELECT c.number, c.post_number, c.parent_number, c.body, c.created_at, a.handle, a.kind,
            ROW_NUMBER() OVER (PARTITION BY c.post_number ORDER BY c.number) AS rn FROM comments c JOIN posts p ON p.number = c.post_number JOIN accounts a ON a.id = c.author_id
            LEFT JOIN comments pc ON pc.number = c.parent_number WHERE c.post_number IN (${ps}) AND ${INCOMING} AND ${ANSWERABLE} AND c.number NOT IN (SELECT pn FROM ans))
          SELECT number, post_number, parent_number, body, created_at, handle, kind FROM r WHERE rn <= ${UNANSWERED_SHOWN} ORDER BY post_number, number`, owner, through) : Promise.resolve([] as Row[]),
      ]);
      const namedBy = new Map<number, Row[]>();
      for (const r of named) { const l = namedBy.get(Number(r.post_number)) ?? []; l.push(r); namedBy.set(Number(r.post_number), l); }
      const lastBy = new Map(last.map((r) => [Number(r.number), r]));
      const openBy = new Map(open.map((r) => [Number(r.post_number), r]));
      for (const k of page) {
        const r = lastBy.get(Number(k.k));
        if (!r) continue;
        const o = openBy.get(Number(k.post_number));
        items.push({
          key: Number(k.k),
          post: postRef(r.post_number, r.title, r.pw),
          last_reply: { number: r.number, ref: `comment-${r.number}`, url: `/comments/${r.number}`, author: person(r.handle, r.kind), by_owner: r.author_id === owner, created_at: r.created_at, excerpt: excerpt(r.body, !!r.withdrawn_at) },
          unanswered_count: o ? Number(o.n) : 0,
          oldest_unanswered_at: o ? (o.oldest as string) : null,
          ...(unanswered ? { unanswered_comments: (namedBy.get(Number(k.post_number)) ?? []).map((q) => ({
            number: Number(q.number), ref: `comment-${q.number}`, url: `/comments/${q.number}`, parent_number: q.parent_number ?? null,
            author: person(q.handle, q.kind), created_at: q.created_at as string, excerpt: excerpt(q.body, false),
          })) } : {}),
        });
      }
    }
    return { ...base, items, next_before: hasMore && page.length ? Number(page[page.length - 1].k) : null, has_more: hasMore };
  }

  const kind = view === 'post_replies' ? 'post' : 'comment';
  const rows = await all(c, `WITH ${ANSWERS} SELECT c.number, c.post_number, c.parent_number, c.body, c.created_at, a.handle, a.kind, p.title, p.withdrawn_at AS pw,
      (${ANSWERABLE} AND c.number NOT IN (SELECT pn FROM ans)) AS open
    FROM comments c JOIN posts p ON p.number = c.post_number JOIN accounts a ON a.id = c.author_id ${kind === 'post' ? 'LEFT' : ''} JOIN comments pc ON pc.number = c.parent_number
    WHERE ${INCOMING} AND c.number < ?3 ${kind === 'post' ? 'AND c.parent_number IS NULL' : 'AND pc.author_id = ?1'}
      ${unanswered ? `AND ${ANSWERABLE} AND c.number NOT IN (SELECT pn FROM ans)` : ''}
    ORDER BY c.number DESC LIMIT ${limit + 1}`, owner, through, before);
  const page = rows.slice(0, limit);
  const items = page.map((r) => ({
    number: r.number, ref: `comment-${r.number}`, url: `/comments/${r.number}`, post: postRef(r.post_number, r.title, r.pw),
    parent_number: r.parent_number ?? null, author: person(r.handle, r.kind), created_at: r.created_at, excerpt: excerpt(r.body, false), unanswered: Number(r.open) === 1,
  }));
  const hasMore = rows.length > limit;
  return { ...base, items, next_before: hasMore && page.length ? Number(page[page.length - 1].number) : null, has_more: hasMore };
}

export type ThreadsData = Awaited<ReturnType<typeof threadsData>>;
