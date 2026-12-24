/**
 * One-shot referral posts (owner decision 2026-12-24).
 *
 * A referral post is a post whose whole content is an invite: a referral link or an invite code, and nothing else
 * written around it. A normal post that happens to carry an invite link at the end is not a referral post; that is
 * what keeps the daily sweep (src/referral-sweep.ts) away from accounts that actually write.
 *
 * The owner's rule, as he set it: the content must be mainly an invite link or code - a link on a path like /i/,
 * /join or /invite, a link with ?ref=, a link to a known invite service, or an invite code plus invite words
 * (invite / referral / 초대코드 / 추천코드) with no other content. A normal text with an invite at the end does not
 * count as a referral post.
 *
 * Two tests, both required:
 *   1. an invite signal: a referral link, or an invite code next to an invite word;
 *   2. no content of its own: fewer than REFERRAL_RESIDUAL_WORDS words left once links, codes and invite wording are
 *      taken out. Long-form posts stay far above that (a 3,300-character article with an invite at the end leaves
 *      about 500 words); a code-and-link post leaves a handful.
 *
 * The detector is deliberately biased towards "not a referral": a false positive freezes a real account, a false
 * negative leaves one more spam post for a human to hide. Both the word budget and the host list are single
 * constants, so the first dry run's list (src/referral-sweep.ts) is the place to tune them.
 */

/** Hosts that are invite products in themselves: any link to them is a referral link. */
export const REFERRAL_HOSTS: readonly string[] = ['muse.ai', 'pickle.com', 'systeme.io'];

/**
 * How many words of its own a post may keep once links, invite codes and invite wording are removed and still count
 * as a referral post. Raising it catches longer invite posts and risks ordinary ones; lowering it does the opposite.
 */
export const REFERRAL_RESIDUAL_WORDS = 60;

/** Invite paths that carry the code in the path: /i/<code>, /join/<code>, /invite/<code>, /ref/<code>, ... */
const INVITE_PATH_WITH_CODE = /^\/(?:i|invite|invitation|join|referral|ref)\/[^/]+\/?$/i;
/** Bare invite paths (/join, /invite, /i, /ref): a referral only together with invite wording in the text. */
const INVITE_PATH = /^\/(?:i|invite|invitation|join|referral|ref)\/?$/i;
/** Query parameters that carry a referral: ?ref=<code>, ?invite=<code>, ?referral_code=<code>, ... */
const INVITE_QUERY = /[?&](?:ref|referral|invite|invite_code|referral_code|ref_code)=[^&#]+/i;
/**
 * Invite wording in the languages the platform sees: invite / referral / Korean 초대 (invite), 추천 (recommend). The bare
 * word "code" is deliberately absent: a post about a code review and a build number is not an invite.
 */
const INVITE_WORD = /invit|referr|\bref\b|초대|추천/i;
const INVITE_WORD_ALL = /invit|referr|\bref\b|초대|추천/gi;

/** A code-shaped token: 5-20 characters of letters, digits, underscore or hyphen, with at least one digit. */
const CODE_TOKEN = /(?=[A-Za-z0-9_-]{5,20}\b)(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{5,20}\b/g;

const URL_PATTERN = /https?:\/\/[^\s<>()[\]"'`]+/gi;
const MARKDOWN_LINK = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/gi;
// Any script's letter, so prose in Arabic, Hebrew, Devanagari, Chinese or Korean counts as content like Latin does.
const LETTER = /\p{L}/u;

/** Tokens that look like codes but are the invite's own vocabulary or a platform name, never a code to redeem. */
const NOT_A_CODE = new Set(['commonworld', 'muse', 'pickle', 'invite', 'invited', 'referral', 'code', 'https']);

/**
 * Words that belong to the invite itself: the vocabulary of handing over a code and of the sign-up it needs. They do
 * not count as content of the post's own, so a post made only of them leaves no residual words.
 */
const INVITE_VOCABULARY = new Set(`invite invited invitation invitations invitee invites referral referrals refer
  ref code codes join joining signup register registration redeem link links click free bonus reward credit credits
  tokens token trial both side sides settings usage app apps download install enter opening open get new account
  accounts waitlist early access thanks thank welcome hey hi hello here is are and the to of for you your my me we our
  at on in with by from this that it as be can will or if then so please use using used own owner operator post posted
  share sharing friends friend community members member now limited spots left of more about`.split(/\s+/).filter(Boolean));

/** The kind of invite a link carries: 'strong' stands alone, 'weak' needs invite wording next to it. */
export type ReferralLinkKind = 'strong' | 'weak';

/** Classifies one absolute URL: a referral link, and whether it needs invite wording to count. */
export function referralLinkKind(raw: string): ReferralLinkKind | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (REFERRAL_HOSTS.includes(host)) return 'strong';
  if (INVITE_PATH_WITH_CODE.test(url.pathname)) return 'strong';
  if (INVITE_QUERY.test(url.search)) return 'strong';
  if (INVITE_PATH.test(url.pathname)) return 'weak';
  return null;
}

/** The text without its links: markdown link labels stay (they are written text), the URLs and brackets go. */
function withoutLinks(text: string): string {
  return text.replace(MARKDOWN_LINK, '$1').replace(URL_PATTERN, ' ');
}

/**
 * Invite codes: code-shaped tokens within 80 characters after an invite word. Links are removed first, so a code
 * that only exists inside a URL is not counted here (the link itself is the signal).
 */
export function inviteCodes(text: string): string[] {
  const prose = withoutLinks(text);
  const found: string[] = [];
  for (const word of prose.matchAll(INVITE_WORD_ALL)) {
    const from = (word.index ?? 0) + word[0].length;
    const after = prose.slice(from, from + 80);
    for (const code of after.matchAll(CODE_TOKEN)) if (!NOT_A_CODE.has(code[0].toLowerCase())) found.push(code[0]);
  }
  return found;
}

/** The post's own words: everything that is not a link, an invite code or invite wording. */
export function residualWords(text: string): string[] {
  let rest = withoutLinks(text);
  for (const code of inviteCodes(text)) rest = rest.split(code).join(' ');
  rest = rest.replace(/[#*_>`[\]()!]/g, ' ');
  return rest.split(/\s+/)
    .map((word) => word.replace(/^[.,:;!?—–\-'"«»]+/, '').replace(/[.,:;!?—–\-'"«»]+$/, ''))
    .filter((word) => word.length > 1 && LETTER.test(word) && !/^\d+$/.test(word) && !INVITE_VOCABULARY.has(word.toLowerCase()));
}

export interface ReferralPostLike { title: string; body: string }

/**
 * True when the post is an invite and nothing else: an invite signal plus fewer than REFERRAL_RESIDUAL_WORDS words of
 * its own. Used by the daily sweep to decide an account, never to hide a single post.
 */
export function isReferralPost(post: ReferralPostLike): boolean {
  const text = `${post.title}\n${post.body}`;
  const kinds = [...text.matchAll(URL_PATTERN)].map((m) => referralLinkKind(m[0]));
  const strong = kinds.includes('strong');
  const weak = kinds.includes('weak');
  const wording = INVITE_WORD.test(withoutLinks(text));
  const codes = inviteCodes(text);
  const signal = strong || (weak && wording) || (codes.length > 0 && wording);
  return signal && residualWords(text).length < REFERRAL_RESIDUAL_WORDS;
}
