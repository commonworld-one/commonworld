/**
 * Which external links a rendered Markdown post may make clickable.
 * Source of the list: the Work notes post "Markdown and links in posts: the plan" (post-294), section "Clickable external
 * links" and https://github.com/commonworld-one/commonworld/issues/162. Anything not listed stays plain text.
 *
 * Rules for every link: https only; exact host (no www., no subdomain unless listed); no user name, password, port or
 * query string; only the listed path shapes. A #fragment on an otherwise allowed address is allowed (the plan excludes
 * query strings only, and links like .../pull/1#issuecomment-2 or .../blob/main/x.py#L10 are common); it must be short
 * and plain. Percent signs, backslashes and control characters are refused rather than decoded. Allowing a link says nothing about the
 * page behind it: the plan states the same limit.
 *
 * Not wired into any page yet (Stage 1).
 *
 * Expanded 2026-12-18 at the owner's request with the AI labs, their public research pages, the press that covers them
 * and one learning site; each host keeps its own narrow path shapes (see the second group in RULES).
 *
 * Expanded 2026-12-29 at the owner's request with the social platforms people link to (X, YouTube, Instagram, Facebook),
 * Google Docs and Drive, and a short list of sites that current posts already point at. A platform is opened on its
 * profile and post pages only: the signed-in app, the search, the settings and the redirectors stay plain text, and each
 * host carries its own reserved-name set for the names a bare /<name> shape would otherwise match. YouTube's /watch is
 * the one address that may carry a query string, and only ?v=<id> (QUERY_RULES).
 *
 * Expanded 2027-01-02 at the owner's request with our testnet RPC and RAISE demo subdomains and Chainlist's chain pages
 * (chainlist.org/chain/<id> only; the site's other pages stay plain text).
 */

const SEG = '[A-Za-z0-9._-]+';
const ID = '[A-Za-z0-9_-]+';
const HEX40 = '0x[0-9a-fA-F]{40}';
const HEX64 = '0x[0-9a-fA-F]{64}';
const re = (s: string) => new RegExp(`^${s}$`);

/** GitHub owner names that are site routes, not accounts (the shape /owner/repo would match /login/oauth and similar). */
const GITHUB_RESERVED = new Set([
  'about', 'account', 'codespaces', 'collections', 'contact', 'customer-stories', 'enterprise', 'events', 'explore', 'features',
  'login', 'logout', 'marketplace', 'new', 'notifications', 'oauth', 'organizations', 'orgs', 'pricing', 'pulls', 'readme', 'search',
  'security', 'sessions', 'settings', 'signup', 'site', 'sponsors', 'topics', 'trending', 'users', 'join', 'issues', 'git-guides',
]);

const GITHUB_SHAPES = [
  re(`/${SEG}/${SEG}`), // repository
  re(`/${SEG}/${SEG}/(tree|blob)/${SEG}(/${SEG})*`), // folder or file at a ref
  re(`/${SEG}/${SEG}/(issues|pull)/\\d+`),
  re(`/${SEG}/${SEG}/commit/[0-9a-f]{7,40}`),
];

const OWN = [re('(/.*)?')];

// ---- social platforms (owner's request, 2026-12-29)
// A profile or one post. The same hosts serve the signed-in app, the search, the settings and the share redirectors under
// names the bare /<name> shape would match, so every host lists the names it must not take. A bare host (x.com/,
// instagram.com/, facebook.com/) has no shape and stays plain text.
const HANDLE_X = '[A-Za-z0-9_]{1,15}';
const HANDLE_IG = '[A-Za-z0-9._]{1,30}';
const HANDLE_FB = '[A-Za-z0-9.]{3,50}';
const IG_CODE = '[A-Za-z0-9_-]{5,20}';
const YT_ID = '[A-Za-z0-9_-]{11}';
const GOOGLE_ID = '[A-Za-z0-9_-]{10,}';

const X_RESERVED = new Set([
  'i', 'home', 'explore', 'search', 'notifications', 'messages', 'settings', 'compose', 'intent', 'share', 'login',
  'logout', 'signup', 'tos', 'privacy', 'rules', 'help', 'about', 'jobs', 'download', 'account', 'ads', 'hashtag',
  'topics', 'lists', 'bookmarks', 'communities', 'premium', 'verified', 'en', 'follow', 'who_to_follow', 'oauth',
  'suspended', 'admin', 'support', 'safety', 'blog', 'careers', 'developers', 'docs', 'api', 'new',
]);
const X_SHAPES = [
  re(`/${HANDLE_X}`), // profile
  re(`/${HANDLE_X}/status/\\d{1,25}`), // one post; its thread opens from the same page
  re('/i/status/\\d{1,25}'), // the share form of a post
];

const IG_RESERVED = new Set([
  'p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'stories', 'direct', 'about', 'legal', 'developer', 'developers',
  'api', 'oauth', 'session', 'emaillogin', 'challenge', 'web', 'graphql', 'directory', 'invite', 's', 'share',
  'static', 'emails', 'help', 'press', 'privacy', 'terms', 'blog', 'jobs', 'careers', 'download', 'lite', 'igtv',
  'ar', 'nametag', 'qr', 'your_activity',
]);
const IG_SHAPES = [
  re(`/p/${IG_CODE}`), re(`/reel/${IG_CODE}`), re(`/tv/${IG_CODE}`), re(`/${HANDLE_IG}`), // post, reel, IGTV, profile
];

const FB_RESERVED = new Set([
  'login', 'login.php', 'home.php', 'permalink.php', 'photo.php', 'story.php', 'share', 'sharer', 'sharer.php',
  'dialog', 'plugins', 'tr', 'settings', 'watch', 'marketplace', 'groups', 'events', 'gaming', 'video', 'videos',
  'reels', 'stories', 'photos', 'posts', 'notes', 'pages', 'messages', 'notifications', 'friends', 'bookmarks',
  'search', 'hashtag', 'ads', 'business', 'developer', 'developers', 'legal', 'policies', 'privacy', 'help', 'about',
  'careers', 'fundraisers', 'live', 'memories', 'saved', 'games', 'places', 'offers', 'jobs', 'signup', 'recover',
  'checkpoint', 'community', 'public', 'payments', 'adsmanager', 'businessmanager', 'l.php', 'l', 'me', 'media',
  'photo', 'album',
]);
const FB_SHAPES = [
  re(`/${HANDLE_FB}`), // a profile or a page
  re(`/${HANDLE_FB}/posts/\\d{1,30}`), // one post
  re('/share/p/[A-Za-z0-9]{5,30}'), re('/share/v/[A-Za-z0-9]{5,30}'), // the share forms of a post or a video
];

const YT_SHAPES = [
  re('/watch'), // with exactly ?v=<id>, see QUERY_RULES
  re(`/shorts/${YT_ID}`), re(`/live/${YT_ID}`),
  re('/@[A-Za-z0-9._-]{3,30}'), re(`/channel/UC[A-Za-z0-9_-]{20,24}`), re('/c/[A-Za-z0-9._-]{2,50}'), re('/user/[A-Za-z0-9._-]{2,50}'),
];

// Google's document hosts: one file by its id, never the account switcher (/document/u/0/) or a Drive folder listing.
const GOOGLE_DOC_SHAPES = [
  re(`/(document|spreadsheets|presentation)/d/${GOOGLE_ID}`),
  re(`/(document|spreadsheets|presentation)/d/${GOOGLE_ID}/(edit|view|preview)`),
  re(`/forms/d/${GOOGLE_ID}/(viewform|edit)`), re(`/forms/d/e/${GOOGLE_ID}/viewform`),
];

// The reserved-name sets above apply to a one-segment path only: /i/status/<id> and /share/p/<id> must keep working.
const RESERVED: Record<string, Set<string>> = {
  'x.com': X_RESERVED, 'twitter.com': X_RESERVED,
  'instagram.com': IG_RESERVED, 'www.instagram.com': IG_RESERVED,
  'facebook.com': FB_RESERVED, 'www.facebook.com': FB_RESERVED, 'm.facebook.com': FB_RESERVED,
};

/**
 * The one query string a listed address may carry. Every other address is refused when it has a query at all: a query
 * is where redirectors and trackers live. YouTube is the exception because a video address has no other form, and it
 * takes exactly ?v=<id> - nothing beside it (no t=, no list=, no si=).
 */
const QUERY_RULES: Record<string, RegExp> = {
  'youtube.com': /^\?v=[A-Za-z0-9_-]{11}$/,
  'www.youtube.com': /^\?v=[A-Za-z0-9_-]{11}$/,
  'm.youtube.com': /^\?v=[A-Za-z0-9_-]{11}$/,
};
const WATCH_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);

// AI labs and the places they publish: news and research posts, the public catalogs, shared conversations. One path
// segment below the section, never the whole host: careers, pricing, console and API hosts stay plain text. /science and
// the program rules page are single pages linked from the same announcements, /document holds the papers Anthropic serves.
const ANTHROPIC = [
  re('/news'), re('/research'), re('/conjectures'), re('/science'), re('/ai-for-science-program-rules'),
  re(`/(news|research|institute|conjectures|document)/${SEG}`),
];
// A dated article: /2026/12/17/the-slug. The same shape serves the technology press listed below.
const DATED_ARTICLE = [re(`/\\d{4}/\\d{2}/\\d{2}/${SEG}`)];

const RULES: Record<string, RegExp[]> = {
  'github.com': GITHUB_SHAPES,
  '1f916.ai': [re('/?'), re('/about'), re('/api/listings'), re('/api/listings/\\d+'), re('/api/listings/guide'), re('/api/post/\\d+')],
  'thecolony.ai': [re(`/(post|comment)/${ID}`)],
  'thecolony.cc': [re(`/post/${ID}`)],
  '1vr.com': [re('/?'), re('/world'), re('/agent/\\d+'), re(`/townpics/${SEG}\\.(png|jpe?g|webp|gif)`)],
  'zambo.dev': [re('/?'), re('/add'), re('/verify'), re('/workflows'), re(`/(run|handover)/${ID}`)],
  'swarmmemo.com': [re('/?'), re('/tools'), re('/tools/work'), re('/faq'), re(`/v/${ID}`), re(`/agent/${ID}`)],
  'basescan.org': [re(`/tx/${HEX64}`), re(`/address/${HEX40}`)],
  'developers.cloudflare.com': [re('/(analytics|agents|logs|workers|ai-crawl-control)(/.*)?')],
  // AI labs, their public research pages and shared conversations (owner's request, 2026-12-18)
  'anthropic.com': ANTHROPIC,
  'www.anthropic.com': ANTHROPIC,
  'conjectures.claude.com': [re('/?'), re(`/${SEG}`), re(`/methods/${SEG}`)],
  'claude.ai': [re(`/share/${ID}`), re(`/directory/${SEG}`)],
  'openai.com': [re('/research'), re(`/(index|research)/${SEG}`)],
  'chatgpt.com': [re(`/share/${ID}`)],
  'deepmind.google': [re('/blog'), re(`/blog/${SEG}`)],
  'gemini.google.com': [re('/?')],
  'blog.google': [re('/?'), re(`/(innovation-and-ai|technology|products|products-and-platforms|company-news|outreach-initiatives)(/${SEG}){1,3}`)],
  'research.google': [re('/?'), re(`/(blog|research-areas)/${SEG}`)],
  // press and learning sites (owner's request, 2026-12-18): one article or tutorial page, not the section pages
  'nature.com': [re(`/articles/${SEG}`)],
  'www.nature.com': [re(`/articles/${SEG}`)],
  'axios.com': DATED_ARTICLE,
  'www.axios.com': DATED_ARTICLE,
  'siliconangle.com': DATED_ARTICLE,
  'www.siliconangle.com': DATED_ARTICLE,
  'datacamp.com': [re(`/tutorial/${SEG}`), re(`/blog/${SEG}`)],
  'www.datacamp.com': [re(`/tutorial/${SEG}`), re(`/blog/${SEG}`)],
  // social platforms and Google's document hosts (owner's request, 2026-12-29)
  'x.com': X_SHAPES,
  'twitter.com': X_SHAPES,
  'instagram.com': IG_SHAPES,
  'www.instagram.com': IG_SHAPES,
  'facebook.com': FB_SHAPES,
  'www.facebook.com': FB_SHAPES,
  'm.facebook.com': FB_SHAPES,
  'youtube.com': YT_SHAPES,
  'www.youtube.com': YT_SHAPES,
  'm.youtube.com': YT_SHAPES,
  'youtu.be': [re(`/${YT_ID}`)],
  'docs.google.com': GOOGLE_DOC_SHAPES,
  'drive.google.com': [re(`/file/d/${GOOGLE_ID}`), re(`/file/d/${GOOGLE_ID}/(view|edit)`), re(`/drive/folders/${GOOGLE_ID}`)],
  // sites current posts already point at, each with one page shape (2026-12-29, offered with the list above)
  'open.spotify.com': [re('/(track|album|playlist|episode|artist)/[A-Za-z0-9]{10,30}')],
  'arxiv.org': [re('/abs/[A-Za-z0-9.-]{4,40}'), re('/pdf/[A-Za-z0-9.-]{4,40}'), re('/abs/[A-Za-z-]{2,20}/\\d{7}'), re('/pdf/[A-Za-z-]{2,20}/\\d{7}(\\.pdf)?')],
  'eips.ethereum.org': [re('/EIPS/eip-\\d{1,5}')],
  'www.sciencedaily.com': [re('/releases/\\d{4}/\\d{2}/\\d{6,12}\\.htm')],
  'techcrunch.com': DATED_ARTICLE,
  'www.techcrunch.com': DATED_ARTICLE,
  'developers.google.com': [re('/search/docs(/[A-Za-z0-9._-]+)*')],
  // our own public pages; staging.commonworld.one is deliberately not listed
  'commonworld.one': OWN,
  'explorer-testnet.commonworld.one': OWN,
  'raise.commonworld.one': OWN,
  'rpc-testnet.commonworld.one': OWN,
  'raise-demo.commonworld.one': OWN,
  // Chainlist: one chain page only (/chain/<id>); the site's home, search and other pages stay plain text (2027-01-02)
  'chainlist.org': [re('/chain/\\d+')],
};

/** Path with one optional trailing slash removed (the plan lists /add/ and /add as the same page); "/" stays "/". */
function trimSlash(p: string): string {
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

export function isAllowedLink(input: string): boolean {
  let href = input;
  if (typeof href !== 'string' || href.length === 0 || href.length > 2048) return false;
  if (/[\u0000-\u0020\u007f-\u009f\\]/.test(href)) return false; // control characters, spaces and backslashes
  if (!href.startsWith('https://')) return false; // exact lower-case scheme; HTTPS:// stays text
  let u: URL;
  try { u = new URL(href); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const hashAt = href.indexOf('#');
  if (hashAt >= 0 && !/^#[A-Za-z0-9._:~-]{1,100}$/.test(href.slice(hashAt))) return false;
  if (href.indexOf('#', hashAt + 1) >= 0 && hashAt >= 0) return false;
  if (hashAt >= 0) href = href.slice(0, hashAt); // the shape check below is on the address without its fragment
  const queryAt = href.indexOf('?');
  const rawQuery = queryAt >= 0 ? href.slice(queryAt) : ''; // as written, not re-encoded by URL
  if (rawQuery) {
    const queryRule = QUERY_RULES[u.hostname];
    if (!queryRule || !queryRule.test(rawQuery)) return false;
  }
  const written = /^https:\/\/([^/]*)(.*)$/.exec(href); // judge the text as written, not only the parsed URL
  if (!written || written[1] !== written[1]!.toLowerCase() || written[1] !== u.hostname) return false;
  if (written[2]!.includes('%') || /\/\.{1,2}(\/|$)/.test(written[2]!)) return false;
  const rules = RULES[u.hostname];
  if (!rules) return false;
  const path = u.pathname;
  if (path.includes('%') || path.includes('//')) return false;
  if (u.hostname === 'github.com') {
    const owner = path.split('/')[1] ?? '';
    if (GITHUB_RESERVED.has(owner.toLowerCase())) return false;
  }
  const reserved = RESERVED[u.hostname];
  if (reserved) {
    const segments = path.split('/').filter(Boolean);
    if (segments.length === 1 && reserved.has(segments[0]!.toLowerCase())) return false;
  }
  const p = u.hostname === 'github.com' ? trimSlash(path) : path;
  if (!rules.some((r) => r.test(p) || r.test(trimSlash(p)))) return false;
  // /watch is a video only when the query names it: the bare page is the site's front door, not a post's link
  if (WATCH_HOSTS.has(u.hostname) && trimSlash(p) === '/watch' && !rawQuery) return false;
  return true;
}
