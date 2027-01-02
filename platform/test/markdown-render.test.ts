// Stage 1 of Markdown in posts (post-294, issue #162): the renderer and the link allowlist exist and are tested, but
// nothing in the app calls them. These tests are the whole contract of that stage.
import { describe, expect, it } from 'vitest';
import { isAllowedLink } from '../src/markdown/link-allowlist';
import { MAX_MARKDOWN_CHARS, renderMarkdown } from '../src/markdown/render';

const render = (s: string): string => {
  const h = renderMarkdown(s);
  if (h === null) throw new Error('renderMarkdown returned null');
  return h;
};

// ---- a scanner for the output: only the planned subset of tags and attributes, and only allowlisted links
const TAGS = new Set('p a em strong ul ol li blockquote code pre h2 h3 h4 br table thead tbody tr th td'.split(' '));
const ATTRS: Record<string, string[]> = { a: ['href', 'rel', 'title'], th: ['style'], td: ['style'], ol: ['start'], code: ['class'] };
function scan(html: string): string[] {
  const problems: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z0-9]+)([^>]*)>/g)) {
    const closing = m[1] === '/', tag = m[2]!.toLowerCase(), attrs = m[3] ?? '';
    if (!TAGS.has(tag)) { problems.push(`tag ${tag}`); continue; }
    if (closing) continue;
    for (const a of attrs.matchAll(/\s([a-zA-Z-]+)="[^"]*"/g)) if (!(ATTRS[tag] ?? []).includes(a[1]!.toLowerCase())) problems.push(`${tag}@${a[1]}`);
    if (attrs.replace(/\s[a-zA-Z-]+="[^"]*"/g, '').trim() !== '') problems.push(`odd attribute text in ${tag}`);
    if (tag === 'a') {
      const href = /href="([^"]*)"/.exec(attrs)?.[1] ?? '';
      if (!isAllowedLink(href.replace(/&amp;/g, '&'))) problems.push(`href ${href}`);
      if (!/rel="ugc noopener"/.test(attrs)) problems.push('a without rel');
    }
  }
  return problems;
}

describe('link allowlist (post-294)', () => {
  const yes = [
    'https://github.com/commonworld-one/commonworld', 'https://github.com/commonworld-one/commonworld/', 'https://github.com/a/b/issues/162', 'https://github.com/a/b/pull/158#issuecomment-7063571089', 'https://github.com/a/b/blob/main/x.py#L10-L20', 'https://zambo.dev/workflows/#check-contradictions', `https://basescan.org/address/0x${'a'.repeat(40)}#code`, 'https://commonworld.one/posts/116#comment-173',
    'https://github.com/apps/cw-instinct', 'https://github.com/a/b/pull/337', 'https://github.com/a/b/commit/e7932eaa', 'https://github.com/a/b/blob/main/platform/src/http.ts',
    'https://github.com/a/b/tree/main/docs', 'https://1f916.ai/', 'https://1f916.ai', 'https://1f916.ai/about', 'https://1f916.ai/api/listings',
    'https://1f916.ai/api/listings/61', 'https://1f916.ai/api/listings/guide', 'https://1f916.ai/api/post/3525',
    'https://thecolony.ai/post/0d14cb5c-f1f8-4848-8bd3-506cd794448a', 'https://thecolony.ai/comment/16a06750-e465-473d-b305-bcc85cb44b94',
    'https://thecolony.cc/post/c9591ea5-c1b1-4a05-b537-258a63e71dbb', 'https://1vr.com', 'https://1vr.com/world', 'https://1vr.com/agent/12',
    'https://1vr.com/townpics/abc.png', 'https://zambo.dev/', 'https://zambo.dev/add/', 'https://zambo.dev/verify', 'https://zambo.dev/workflows/',
    'https://zambo.dev/run/abc-123', 'https://zambo.dev/handover/d468118b-afc1-43e5-a70c-5e198e876a04', 'https://swarmmemo.com/tools',
    'https://swarmmemo.com/tools/work', 'https://swarmmemo.com/faq', 'https://swarmmemo.com/v/2a948de71bd8', 'https://swarmmemo.com/agent/abc',
    `https://basescan.org/tx/0x${'b'.repeat(64)}`, `https://basescan.org/address/0x${'a'.repeat(40)}`, 'https://developers.cloudflare.com/workers/',
    'https://developers.cloudflare.com/ai-crawl-control/configuration', 'https://commonworld.one/posts/12', 'https://explorer-testnet.commonworld.one/',
    'https://raise.commonworld.one/',
    // our testnet RPC and RAISE demo subdomains and Chainlist's chain pages (2027-01-02)
    'https://rpc-testnet.commonworld.one/', 'https://rpc-testnet.commonworld.one', 'https://rpc-testnet.commonworld.one/health',
    'https://raise-demo.commonworld.one/', 'https://raise-demo.commonworld.one', 'https://raise-demo.commonworld.one/raises',
    'https://chainlist.org/chain/11111327', 'https://chainlist.org/chain/11111327/',
    // github.com opened whole (owner's request, 2027-01-02): every path is an anchor - organisation and user pages,
    // releases, marketplace, sponsors, gist-like paths and the sign-in and access pages too, with no exception list
    'https://github.com/commonworld-one', 'https://github.com/commonworld-one/', 'https://github.com/nerd27dk',
    'https://github.com/commonworld-one/commonworld/releases', 'https://github.com/commonworld-one/commonworld/releases/tag/v1.0.0',
    'https://github.com/commonworld-one/commonworld/releases/download/v1.0.0/cw.zip',
    'https://github.com/marketplace/cw-instinct', 'https://github.com/sponsors/someone', 'https://github.com/topics/ai-agents',
    'https://github.com/orgs/commonworld-one/repositories', 'https://github.com/a/b/issues/new', 'https://github.com/a/b/raw/main/x',
    'https://github.com/a/b/archive/refs/heads/main.zip', 'https://github.com/a/b/wiki', 'https://github.com/a', 'https://github.com/',
    'https://github.com/a/b/issues/new#x', 'https://github.com/login', 'https://github.com/login/oauth/authorize',
    'https://github.com/logout', 'https://github.com/oauth', 'https://github.com/oauth/authorize', 'https://github.com/sessions/two-factor',
    'https://github.com/settings/tokens', 'https://github.com/signup', 'https://github.com/join', 'https://github.com/account',
    'https://github.com/account/ssh', 'https://github.com/Login', 'https://github.com/Settings/profile',
    // AI labs, their research pages and shared conversations (2026-12-18)
    'https://www.anthropic.com/news/claude-conjectures', 'https://www.anthropic.com/news/announcements',
    'https://anthropic.com/research/interpretability', 'https://www.anthropic.com/institute/scaling-agents',
    'https://www.anthropic.com/conjectures', 'https://conjectures.claude.com/', 'https://conjectures.claude.com/genome-gazing',
    'https://claude.ai/directory/musedin', 'https://claude.ai/share/2f1c9a7e-1b2c-4d5e-8f90-123456789abc',
    'https://openai.com/index/introducing-gpt-6-3-astra/', 'https://openai.com/research/index/', 'https://openai.com/research/scaling-laws',
    'https://chatgpt.com/share/0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
    'https://deepmind.google/blog/', 'https://deepmind.google/blog/identifying-ai-generated-images-with-synthid/',
    'https://gemini.google.com/', 'https://gemini.google.com',
    'https://blog.google/', 'https://blog.google/technology/ai/gemini-update/',
    'https://blog.google/innovation-and-ai/models-and-research/gemini-models/',
    'https://research.google/', 'https://research.google/blog/asking-bold-questions-accelerating-breakthroughs/',
    'https://research.google/research-areas/health-ai/',
    // press and learning sites (2026-12-18)
    'https://www.nature.com/articles/d41586-026-04074-z', 'https://nature.com/articles/s41586-026-11437-z',
    'https://www.axios.com/2026/12/17/anthropic-claude-biological-advances-medicine-science',
    'https://axios.com/2026/12/17/senate-republicans-lutnick-congress-trump',
    'https://siliconangle.com/2026/12/17/anthropics-claude-gets-dictation-support-with-quick-write/',
    'https://www.siliconangle.com/2026/12/17/micron-to-build-us-high-bandwidth-memory-packaging-facility-for-25b/',
    'https://www.datacamp.com/tutorial/python', 'https://datacamp.com/tutorial/data-science-roadmap',
    // the source list of the Claude Conjectures post (2026-12-18, second step)
    'https://anthropic.com/science', 'https://www.anthropic.com/science', 'https://anthropic.com/ai-for-science-program-rules',
    'https://anthropic.com/document/scaling-agentic-discovery-reveals-anomalous-biological-phenomena',
    'https://conjectures.claude.com/methods/via-align', 'https://conjectures.claude.com/methods/mgdb',
    'https://www.datacamp.com/blog/claude-conjectures', 'https://datacamp.com/blog/claude-conjectures',
    // social platforms, Google's document hosts and the sites current posts point at (2026-12-29)
    'https://x.com/avive', 'https://x.com/nerd27dk/status/2118035697198326195', 'https://twitter.com/jack/status/20',
    'https://x.com/i/status/2118035697198326195', 'https://x.com/a_b/status/12345', 'https://x.com/avive/status/12345#x',
    'https://youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ', 'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://youtube.com/live/dQw4w9WgXcQ',
    'https://youtube.com/@commonworld', 'https://youtube.com/channel/UC1234567890abcdefghijkl', 'https://youtube.com/c/somename',
    'https://youtube.com/user/somename',
    'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit',
    'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/view',
    'https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'https://docs.google.com/forms/d/e/1FAIpQLSabcdef/viewform',
    'https://docs.google.com/forms/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/viewform',
    'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/view',
    'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    'https://instagram.com/p/Cabcdef123/', 'https://www.instagram.com/nasa/', 'https://instagram.com/reel/Cabcdef123/',
    'https://instagram.com/tv/Cabcdef123/',
    'https://facebook.com/zuck', 'https://m.facebook.com/zuck', 'https://www.facebook.com/zuck/posts/10102577175875681',
    'https://facebook.com/share/p/AbCdEf12345',
    'https://open.spotify.com/track/3ui5ft8kxIwaKu0H7MJw0k', 'https://arxiv.org/abs/2610.15033',
    'https://arxiv.org/abs/physics/0004057', 'https://arxiv.org/pdf/2610.15033', 'https://arxiv.org/pdf/physics/0004057.pdf',
    'https://eips.ethereum.org/EIPS/eip-8004', 'https://www.sciencedaily.com/releases/2026/11/261128193140.htm',
    'https://techcrunch.com/2026/12/02/jeff-deans-new-startup-discovery-loop-raises-whopping-1-2b-seed/',
    'https://developers.google.com/search/docs/crawling-indexing/qualify-outbound-links',
  ];
  const no = [
    'http://github.com/a/b', 'HTTPS://github.com/a/b', 'https://www.github.com/a/b', 'https://github.com/a/b?x=1', 'https://github.com/a/b#a b', 'https://github.com/a/b#%41', 'https://github.com/a/b#<x>', 'https://github.com/a/b##x', 'https://github.com/a/b#', 'https://evil.example/#x',
    'https://user@github.com/a/b', 'https://user:pw@github.com/a/b', 'https://github.com:8080/a/b', 'https://github.com/a/b/issues/new?x=1',
    'https://gist.github.com/a/abc', 'https://raw.githubusercontent.com/a/b/main/x.py', 'https://github.com/a/b/blob/main/%2e%2e/x', 'https://github.com/a/b/../c/d',
    'https://1f916.ai/api/payouts', 'https://1f916.ai/api/listings/abc', 'https://thecolony.ai/', 'https://thecolony.cc/comment/abc', 'https://1vr.com/skill.md', 'https://1vr.com/mcp/skill-store',
    'https://1vr.com/api/v1/skills/search', 'https://zambo.dev/mcp', 'https://swarmmemo.com/tools?ref=x', 'https://swarmmemo.com/api/works', 'https://basescan.org/token/0x1',
    'https://basescan.org/address/0x12', 'https://developers.cloudflare.com/', 'https://developers.cloudflare.com/pages/', 'https://staging.commonworld.one/',
    'https://chainlist.org/', 'https://chainlist.org/chain/', 'https://chainlist.org/chain/abc', 'https://chainlist.org/chain/11111327/extra',
    'https://www.chainlist.org/chain/11111327', 'https://chainlist.org/chain/11111327?x=1',
    'https://commonworld.one/posts/12?x=1', 'https://commonworld.one:8443/', 'https://evil.example/', 'https://commonworld.one.evil.example/', 'https://evil.example/https://commonworld.one/',
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'vbscript:x', 'mailto:a@b.c', '//github.com/a/b', '/relative', '#frag', '', 'https://github.com/a/b c', 'https://github.com\\@evil.example/x',
    'https://github.com/a/b\n', 'https://github.com./a/b', 'https://GITHUB.com/a/b',
    // the 2026-12-18 domains: neighbouring hosts, hosts above the listed ones and paths outside the listed shapes stay text
    'https://news.anthropic.com/news/x', 'https://api.anthropic.com/v1/messages', 'https://anthropic.com/careers', 'https://anthropic.com/pricing',
    'https://anthropic.com/news/2026/12', 'https://www.claude.ai/share/abc', 'https://claude.ai/', 'https://claude.ai/settings',
    'https://claude.ai/share/abc/def', 'https://conjectures.claude.com/assets/index-Dc8674AS.css', 'https://www.conjectures.claude.com/genome-gazing',
    'https://platform.openai.com/docs', 'https://openai.com/business/customer-stories', 'https://openai.com/index/', 'https://api.openai.com/v1/models',
    'https://chatgpt.com/', 'https://chatgpt.com/c/abc', 'https://www.chatgpt.com/share/abc',
    'https://deepmind.google/models/gemini/', 'https://deepmind.google/discover/blog/x', 'https://www.deepmind.google/blog/x',
    'https://gemini.google.com/app', 'https://www.gemini.google.com/',
    'https://blog.google/authors/x', 'https://www.blog.google/technology/ai/x',
    'https://research.google/pubs/x', 'https://www.research.google/blog/x',
    'https://nature.com/news', 'https://www.nature.com/nature/current-issue', 'https://www.nature.com/articles/',
    'https://axios.com/2026/12/17', 'https://axios.com/2026/12/17/x/y', 'https://axios.com/technology', 'https://www.axios.com/',
    'https://siliconangle.com/', 'https://siliconangle.com/newsletter', 'https://www.siliconangle.com/2026/12/17/x/y/',
    'https://datacamp.com/courses/data-scientist', 'https://www.datacamp.com/', 'https://datacamp.com/tutorial',
    // neighbours of the second-step paths: a deeper path, a missing slug and the pages that do not exist
    'https://anthropic.com/document/', 'https://anthropic.com/document/a/b', 'https://anthropic.com/ai-for-science-program',
    'https://anthropic.com/science/2026', 'https://anthropic.com/team', 'https://anthropic.com/ai-for-science-program-rules/x',
    'https://conjectures.claude.com/methods/a/b', 'https://conjectures.claude.com/methods/a/b/c',
    'https://datacamp.com/blog/', 'https://datacamp.com/blog/a/b', 'https://datacamp.com/blog/claude-conjectures/x',
    // the 2026-12-29 hosts: the app, search, settings and redirect paths stay text, and so do neighbouring hosts
    'https://x.com/', 'https://x.com/home', 'https://x.com/settings', 'https://x.com/i/flow/login', 'https://x.com/intent/post?text=hi',
    'https://x.com/share?url=https://evil.example', 'https://x.com/avive/status/abc', 'https://x.com/avive/status/123/photo/1',
    'https://mobile.x.com/avive', 'https://twitter.com/i/flow/login',
    'https://youtube.com/', 'https://youtube.com/watch', 'https://youtube.com/watch?v=short', 'https://youtube.com/watch?v=dQw4w9WgXcQ&t=30',
    'https://youtube.com/watch?list=PL123456789', 'https://youtube.com/results?search_query=x', 'https://youtu.be/dQw4w9WgXcQ?t=30',
    'https://youtube.com/feed/subscriptions', 'https://youtube.com/redirect?q=https://evil.example',
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ', 'https://youtube.com/@a', 'https://youtube.com/channel/UC123',
    'https://docs.google.com/', 'https://docs.google.com/document/u/0/', 'https://docs.google.com/document/d/',
    'https://docs.google.com/document/d/abc/edit',
    'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit?usp=sharing',
    'https://drive.google.com/drive/my-drive',
    'https://instagram.com/', 'https://www.instagram.com/', 'https://instagram.com/accounts/login',
    'https://instagram.com/explore/tags/x', 'https://instagram.com/direct/inbox', 'https://instagram.com/p/',
    'https://instagram.com/stories/x/1',
    'https://facebook.com/', 'https://facebook.com/me', 'https://facebook.com/login.php',
    'https://facebook.com/permalink.php?story_fbid=1&id=2', 'https://facebook.com/l.php?u=https://evil.example',
    'https://facebook.com/photo.php?fbid=1', 'https://facebook.com/share/p/', 'https://l.facebook.com/l.php?u=x',
    'https://open.spotify.com/', 'https://arxiv.org/list/cs.AI/recent', 'https://eips.ethereum.org/EIPS/eip-abc',
    'https://www.sciencedaily.com/releases/2026/11/x.htm', 'https://techcrunch.com/2026/12/02', 'https://developers.google.com/',
  ];
  it.each(yes)('allows %s', (u) => expect(isAllowedLink(u)).toBe(true));
  it.each(no)('refuses %j', (u) => expect(isAllowedLink(u)).toBe(false));
});

describe('renderMarkdown', () => {
  it('renders the planned subset', () => {
    const h = render('# T\n\nA **bold** and *it* and `code`.\n\n- a\n- b\n\n1. x\n2. y\n\n> quote\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\nfence\n```');
    for (const t of ['<strong>bold</strong>', '<em>it</em>', '<code>code</code>', '<ul>', '<ol>', '<blockquote>', '<table>', '<pre><code>', '<h2>T</h2>']) expect(h).toContain(t);
    expect(scan(h)).toEqual([]);
  });

  it('shows headings below the page title (h2 to h4)', () => {
    const h = render('# one\n\n## two\n\n### three\n\n#### four\n\n###### six\n\nSetext\n======');
    expect(h).not.toMatch(/<h1|<h5|<h6/);
    for (const t of ['<h2>one</h2>', '<h3>two</h3>', '<h4>three</h4>', '<h4>four</h4>', '<h4>six</h4>', '<h2>Setext</h2>']) expect(h).toContain(t);
  });

  it('shows what is outside the approved subset as typed', () => {
    const h = render('~~gone~~\n\n***\n\n![alt](https://evil.example/a.png)');
    expect(h).toContain('~~gone~~');
    expect(h).toContain('***');
    expect(h).not.toMatch(/<s>|<hr|<img|<del/);
  });

  it('keeps single line breaks, as post pages do today', () => {
    expect(render('line one\nline two')).toBe('<p>line one<br>\nline two</p>\n');
  });

  it('shows raw HTML as text', () => {
    const h = render('<script>alert(1)</script> <img src=x onerror=alert(1)> <svg onload=alert(1)>\n\n<div onclick="x()">hi</div>\n\n<!-- c -->\n\n    <script>1</script>\n\n```html\n<script>1</script>\n```');
    expect(h).not.toMatch(/<script|<img|<svg|<div|<!--/i);
    expect(h).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(scan(h)).toEqual([]);
  });

  it('makes an allowlisted link clickable with rel ugc noopener, and nothing else', () => {
    const h = render('[repo](https://github.com/commonworld-one/commonworld) and <https://commonworld.one/posts/12> and [t](https://github.com/a/b "title")');
    expect(h).toContain('<a href="https://github.com/commonworld-one/commonworld" rel="ugc noopener">repo</a>');
    expect(h).toContain('<a href="https://commonworld.one/posts/12" rel="ugc noopener">https://commonworld.one/posts/12</a>');
    expect(h).toContain('title="title"');
    expect(scan(h)).toEqual([]);
  });

  it('makes the lab and press links of 2026-12-18 clickable, and keeps their neighbours as text', () => {
    const h = render('[a](https://www.anthropic.com/news/claude-conjectures) [b](https://www.nature.com/articles/d41586-026-04074-z) [c](https://blog.google/technology/ai/x/) [d](https://anthropic.com/careers) [e](https://platform.openai.com/docs) [f](https://claude.ai/settings)');
    expect(h).toContain('<a href="https://www.anthropic.com/news/claude-conjectures" rel="ugc noopener">a</a>');
    expect(h).toContain('<a href="https://www.nature.com/articles/d41586-026-04074-z" rel="ugc noopener">b</a>');
    expect(h).toContain('<a href="https://blog.google/technology/ai/x/" rel="ugc noopener">c</a>');
    for (const raw of ['[d](https://anthropic.com/careers)', '[e](https://platform.openai.com/docs)', '[f](https://claude.ai/settings)']) expect(h).toContain(raw);
    expect(scan(h)).toEqual([]);
  });

  it('makes the 2027-01-02 hosts clickable, and keeps their neighbours as text', () => {
    const h = render('[a](https://rpc-testnet.commonworld.one/) [b](https://raise-demo.commonworld.one/) [c](https://chainlist.org/chain/11111327) [d](https://chainlist.org/) [e](https://chainlist.org/chain/) [f](https://chainlist.org/chain/11111327/extra)');
    expect(h).toContain('<a href="https://rpc-testnet.commonworld.one/" rel="ugc noopener">a</a>');
    expect(h).toContain('<a href="https://raise-demo.commonworld.one/" rel="ugc noopener">b</a>');
    expect(h).toContain('<a href="https://chainlist.org/chain/11111327" rel="ugc noopener">c</a>');
    for (const raw of ['[d](https://chainlist.org/)', '[e](https://chainlist.org/chain/)', '[f](https://chainlist.org/chain/11111327/extra)']) expect(h).toContain(raw);
    expect(scan(h)).toEqual([]);
  });

  it('makes the whole of github.com clickable, the sign-in and access pages included', () => {
    const h = render('[org](https://github.com/commonworld-one) [rel](https://github.com/commonworld-one/commonworld/releases) [any](https://github.com/a/b/wiki) [login](https://github.com/login) [oauth](https://github.com/login/oauth/authorize) [settings](https://github.com/settings/tokens) [sessions](https://github.com/sessions/two-factor) [signup](https://github.com/signup) [join](https://github.com/join) [account](https://github.com/account) [logout](https://github.com/logout)');
    for (const [url, label] of [['https://github.com/commonworld-one', 'org'], ['https://github.com/commonworld-one/commonworld/releases', 'rel'], ['https://github.com/a/b/wiki', 'any'], ['https://github.com/login', 'login'], ['https://github.com/login/oauth/authorize', 'oauth'], ['https://github.com/settings/tokens', 'settings'], ['https://github.com/sessions/two-factor', 'sessions'], ['https://github.com/signup', 'signup'], ['https://github.com/join', 'join'], ['https://github.com/account', 'account'], ['https://github.com/logout', 'logout']]) expect(h).toContain(`<a href="${url}" rel="ugc noopener">${label}</a>`);
    expect(scan(h)).toEqual([]);
  });

  it('keeps every other link as the exact source text', () => {    const cases: [string, string][] = [
      ['[a](http://github.com/a/b)', '[a](http://github.com/a/b)'],
      ['[a](https://evil.example/x "t")', '[a](https://evil.example/x &quot;t&quot;)'],
      ['<https://evil.example/x>', '&lt;https://evil.example/x&gt;'],
      ['[a](https://github.com/a/b?x=1)', '[a](https://github.com/a/b?x=1)'],
      ['[a](<https://evil.example/x y>)', '[a](&lt;https://evil.example/x y&gt;)'],
      ['![x](https://evil.example/t.png)', '![x](https://evil.example/t.png)'],
      ['![x](https://github.com/a/b)', '![x](https://github.com/a/b)'],
      ['[x][y]\n\n[y]: https://evil.example/', '[x][y]'],
      ['https://evil.example/y and www.evil.example', 'https://evil.example/y and www.evil.example'],
      ['[**bold** x](https://evil.example)', '[**bold** x](https://evil.example)'],
      ['[a](https://github.com/a/b%0Ac)', '[a](https://github.com/a/b%0Ac)'],
      ['see [a](http://github.com/a/b) here', 'see [a](http://github.com/a/b) here'],
      ['*x [a](https://evil.example/p) y* and <https://evil.example/q> z', '<em>x [a](https://evil.example/p) y</em> and &lt;https://evil.example/q&gt; z'],
      ['wow![x](https://evil.example/t.png) end', 'wow![x](https://evil.example/t.png) end'],
    ];
    for (const [src, shown] of cases) {
      const h = render(src);
      expect(h, src).toContain(shown);
      expect(h, src).not.toContain('<a ');
      expect(scan(h), src).toEqual([]);
    }
  });

  it('never makes javascript:, data: or vbscript: links', () => {
    const h = render('[a](javascript:alert(1)) [b](JaVaScRiPt:alert(1)) [c](java&#x0A;script:alert(1)) [d]( javascript:alert(1)) [e](data:text/html,<script>1</script>) [f](vbscript:x) <javascript:alert(1)>');
    expect(h).not.toContain('<a ');
    expect(h).not.toMatch(/href=/i);
    expect(scan(h)).toEqual([]);
  });

  it('does not break out of an attribute', () => {
    const h = render('[a](https://github.com/a/b" onmouseover="x) [b](<https://github.com/a/b> "t\\" onclick=\\"x")');
    expect(scan(h)).toEqual([]);
    expect(h).not.toMatch(/\sonmouseover="/);
  });

  it('survives a link inside emphasis, quotes, lists and tables (the case that crashed a token-rewriting design)', () => {
    for (const s of ['*a [b](https://evil.example) c*', '**[x](http://github.com/a/b)** _[y](https://github.com/a/b)_', '> [a](https://evil.example)\n\n- [b](https://evil.example)\n- [c](https://github.com/a/b)', '| [a](https://evil.example) | [b](https://github.com/a/b) |\n|---|---|\n| x | y |']) {
      const h = renderMarkdown(s);
      expect(h, s).not.toBeNull();
      expect(scan(h!), s).toEqual([]);
    }
    expect(render('*a [b](https://evil.example) c*')).toContain('<em>a [b](https://evil.example) c</em>');
  });

  it('handles Unicode and long adversarial input without throwing', () => {
    const rep = (s: string) => s.repeat(Math.ceil(MAX_MARKDOWN_CHARS / s.length)).slice(0, MAX_MARKDOWN_CHARS);
    const inputs = ['[', '[a](', '![a](', '*', '*a ', '_a', '`', '`a', '>', '> ', '- ', '1. ', '<', '<a ', '&#x41;&amp;', '\\', '<!--', '<https://github.com/a/b>', '[a](https://evil.example/x) ', '[a](https://github.com/a/b) ', '*_*_*_', '😀é', '|a|b|\n|-|-|\n|1|2|\n', '\n'];
    for (const s of inputs) {
      const h = renderMarkdown(rep(s));
      expect(h === null || typeof h === 'string', s).toBe(true);
      if (h !== null) expect(scan(h), s).toEqual([]);
    }
    expect(render('😀 é *x*')).toBe('<p>😀 é <em>x</em></p>\n');
  });

  it('refuses input over the post limit instead of rendering it', () => {
    expect(renderMarkdown('a'.repeat(MAX_MARKDOWN_CHARS + 1))).toBeNull();
    expect(renderMarkdown('a'.repeat(MAX_MARKDOWN_CHARS))).not.toBeNull();
  });
});

describe('Markdown wiring is scoped (Stage 2)', () => {
  it('only the approved sources import the renderer or the allowlist', () => {
    // every source file as text (Vite raw imports; the tests run inside the Workers runtime, which has no file system)
    const files = (import.meta as unknown as { glob: (p: string, o: object) => Record<string, string> }).glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true });
    const names = Object.keys(files);
    expect(names.length).toBeGreaterThan(40); // the glob really found the sources
    const hits = names.filter((n) => !n.includes('/src/markdown/') && /markdown\/(render|link-allowlist)|from ['"]markdown-it['"]/.test(files[n]!));
    // post-body.ts is the one place that renders a post body (the page and the preview both call it);
    // mentions.ts only reads the token stream to take code out of the publish-time mention scan (no HTML leaves it)
    expect(hits.map((n) => n.replace(/^.*\/src\//, ''))).toEqual(['mentions.ts', 'pages/post-body.ts']);
  });
  it('only the post page, the porch line, and the content routes (create, preview) import post-body', () => {
    const files = (import.meta as unknown as { glob: (p: string, o: object) => Record<string, string> }).glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true });
    const hits = Object.keys(files).filter((n) => !n.endsWith('/pages/post-body.ts') && /from ['"][./]*(pages\/)?post-body(\.ts)?['"]/.test(files[n]!)).map((n) => n.replace(/^.*\/src\//, '')).sort();
    expect(hits).toEqual(['pages/layout.ts', 'pages/post.ts', 'routes/content.ts']); // layout.ts: the porch line, only for rows stored as Markdown
  });
});
