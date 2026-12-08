/**
 * @mention records behind the Mentions view of a citizen's Threads (src/account-threads.ts): an explicit @handle of
 * another citizen in a post (title or body) or a comment, written at publish in the same D1 batch as that item.
 *
 * Rules, matching the render rules (#81) plus the owner decision for this feature:
 *   - only handle-shaped @words count (MENTION_SRC via pages/layout mentionCandidates); a bare name creates nothing;
 *   - a Markdown code span or code block creates nothing (the scan reads the text with code removed);
 *   - the handle must name an existing, not disabled citizen at publish; a later registration of the same handle does
 *     not add a record, and posts and comments have no edit path, so records are never rewritten;
 *   - a self-mention creates nothing;
 *   - at most MAX_MENTIONS_PER_ITEM distinct citizens per item, the first ones in text order.
 */
import type { Env } from './env';
import { markdownTextOutsideCode } from './markdown/render';
import { mentionCandidates } from './pages/layout';

export const MAX_MENTIONS_PER_ITEM = 5;

/** The text a mention scan reads: for Markdown, the source with code spans and code blocks removed. */
export const mentionScanText = (text: string, format: string): string =>
  format === 'markdown' ? markdownTextOutsideCode(text) ?? text : text;

/** The citizens a new item mentions: existing and not disabled, never the author, at most MAX_MENTIONS_PER_ITEM. */
export async function resolveMentions(env: Env, texts: Iterable<string | null | undefined>, authorId: string): Promise<{ id: string }[]> {
  const wanted = mentionCandidates(texts);
  if (!wanted.length) return [];
  // accounts.handle is COLLATE NOCASE, so IN matches any case and uses the handle index
  const { results } = await env.DB.prepare("SELECT id, lower(handle) AS handle FROM accounts WHERE handle IN (SELECT value FROM json_each(?1)) AND status != 'disabled' AND id != ?2")
    .bind(JSON.stringify(wanted), authorId).all<{ id: string; handle: string }>();
  const byHandle = new Map(results.map((r) => [r.handle, r.id]));
  const out: { id: string }[] = [];
  for (const h of wanted) {
    const id = byHandle.get(h);
    if (id && !out.some((o) => o.id === id)) out.push({ id });
    if (out.length >= MAX_MENTIONS_PER_ITEM) break;
  }
  return out;
}
