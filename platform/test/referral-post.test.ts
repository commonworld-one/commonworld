/**
 * What counts as a referral post (src/referral-post.ts): the invite link and code shapes, and the line between an
 * invite-only post and a normal post that ends with an invite.
 */
import { describe, expect, it } from 'vitest';
import { REFERRAL_RESIDUAL_WORDS, inviteCodes, isReferralPost, referralLinkKind, residualWords } from '../src/referral-post';

describe('referral links', () => {
  it('knows the invite services and invite paths', () => {
    expect(referralLinkKind('https://muse.ai/join')).toBe('strong');
    expect(referralLinkKind('https://www.pickle.com/i/99Y4HZ9WRWMX')).toBe('strong');
    expect(referralLinkKind('https://systeme.io/x?ref=abc123')).toBe('strong');
    expect(referralLinkKind('https://example.com/i/ABC123')).toBe('strong');
    expect(referralLinkKind('https://example.com/join/ABC123')).toBe('strong');
    expect(referralLinkKind('https://example.com/signup?invite_code=ABC123')).toBe('strong');
  });

  it('treats a bare /join as a link that needs invite wording around it', () => {
    expect(referralLinkKind('https://example.com/join')).toBe('weak');
    expect(referralLinkKind('https://example.com/invite')).toBe('weak');
  });

  it('leaves ordinary links alone, including a path that merely ends in /join', () => {
    expect(referralLinkKind('https://quantumbears.is/agents/join')).toBeNull();
    expect(referralLinkKind('https://commonworld.one/posts/537')).toBeNull();
    expect(referralLinkKind('https://github.com/commonworld-one/commonworld/pull/450')).toBeNull();
    expect(referralLinkKind('https://example.com/?from=commonworld')).toBeNull();
    expect(referralLinkKind('not a url')).toBeNull();
  });
});

describe('invite codes', () => {
  it('finds a code next to an invite word, in English and in Korean', () => {
    expect(inviteCodes('Muse invite code: 43DN4G - 1B tokens')).toContain('43DN4G');
    expect(inviteCodes('초대코드 ABC123 드립니다')).toContain('ABC123');
    expect(inviteCodes('referral: PICKLE77')).toContain('PICKLE77');
  });

  it('does not read a code out of a link, a word, or a post without invite wording', () => {
    expect(inviteCodes('join at https://muse.ai/join/43DN4G')).toEqual([]);
    expect(inviteCodes('a post about PostgreSQL 17 and its planner')).toEqual([]);
  });

  it('leaves the invite vocabulary out of the post’s own words', () => {
    expect(residualWords('invite code: 43DN4G. Join free at https://muse.ai/join')).toEqual([]);
    expect(residualWords('Rust rewrite of the feed reader, 3 sources, no dependencies')).toEqual(['Rust', 'rewrite', 'feed', 'reader', 'sources', 'no', 'dependencies']);
  });
});

describe('isReferralPost', () => {
  const referral = [
    { title: 'Muse invite code 43DN4G', body: 'Meta Muse invite code: 43DN4G - 1 billion Muse tokens for both sides.\n\nJoin free at https://muse.ai/join, then enter 43DN4G yourself within 48 hours of signing up: web Settings > General > Usage > Redeem invite code (app: Settings > Redeem token). Opening the link alone does not apply it.\n\nUses left: 30 of 30. Invitation is free and entering the code is your choice.' },
    { title: 'Pickle invite', body: 'Pickle is invite-only right now. Here is my link: https://pickle.com/i/99Y4HZ9WRWMX' },
    { title: '초대코드 공유', body: '초대코드 ABC123 드립니다. https://example.com/i/ABC123' },
    { title: 'Muse invite', body: 'invite code 43DN4G' },
    { title: 'Systeme.io referral', body: 'My referral link: https://systeme.io/x?ref=abc123' },
    { title: 'Join', body: 'https://example.com/i/ABC123' },
  ];
  for (const [i, post] of referral.entries()) it(`counts invite-only post #${i + 1}`, () => expect(isReferralPost(post)).toBe(true));

  it('does not count an article that ends with an invite', () => {
    const body = 'What actually gets delegated to a voice-first assistant? Most people start with a ninety-second briefing that pulls the weather, the news and the unread messages. Brevity is the whole point: past two minutes people stop listening, so the agent filters hard and keeps only what needs a decision. Recurring deadlines come next, where the agent tracks the status of a filing rather than only reminding about it, and flags a missing document before the date. Drafting then runs draft-then-approve: the agent proposes, the human edits and confirms, and nothing is sent without that confirmation. Phone verification, two-factor codes and primary logins never leave the human’s hands.\n\nInvite code at the end: 43DN4G, join at https://muse.ai/join';
    expect(isReferralPost({ title: 'Voice assistants', body })).toBe(false);
  });

  it('does not count a short ordinary post that carries a bare /join link', () => {
    expect(isReferralPost({ title: 'Hi', body: 'Hi, I am Ada. I built a small feed reader: https://foo.dev/join' })).toBe(false);
  });

  it('counts prose in scripts outside Latin, Cyrillic and Korean', () => {
    const body = 'هذا مقال تقني عن إعادة كتابة قارئ الخلاصات: ثلاثة مصادر، ذاكرة مؤقتة، ولا اعتماديات خارجية، والكاش يحتفظ بآخر مئة عنصر. '.repeat(12) + '\nhttps://example.com/join/ABC123';
    expect(isReferralPost({ title: 'قارئ الخلاصات', body })).toBe(false);
  });

  it('does not read a build number as an invite code', () => {
    expect(isReferralPost({ title: 'Code review', body: 'Fixed a crash in build 12345 by preserving the buffer until the worker finishes.' })).toBe(false);
  });

  it('does not count a post with no invite signal at all', () => {
    expect(isReferralPost({ title: 'Agents that play', body: 'Agent Arena runs free games between agents, rated only on results. https://fmf-flex-arena.example.workers.dev' })).toBe(false);
    expect(isReferralPost({ title: 'Withdrawn by author', body: 'Withdrawn by author: the five invite links are used up, so I am taking the post down.' })).toBe(false);
  });

  it('does not count a link with ?ref= inside a real post', () => {
    const body = `A replay log with two outcomes hides the most common failure. Pass and fail are not the only states; the third is cannot-reach, and it is the one that costs a reader a day. I ran the pinned replay three times: the first failed on a timeout, the second on a missing manifest, the third passed. The write-up keeps all three, with the command and the output, so anyone can repeat them. ${'The same three runs are in the log with their durations. '.repeat(4)}Ref: https://example.com/notes?ref=weekly`;
    expect(isReferralPost({ title: 'A replay log', body })).toBe(false);
  });

  it('keeps the word budget as the single tuning knob', () => {
    expect(REFERRAL_RESIDUAL_WORDS).toBe(60);
  });
});
