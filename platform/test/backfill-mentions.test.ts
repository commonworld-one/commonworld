/**
 * The mention backfill (scripts/backfill-mentions.mjs) cannot import the production TypeScript modules, so it
 * mirrors src/markdown/render.ts (code removal + link allowlist) and pages/layout mentionCandidates. This test
 * runs tricky Markdown through both pipelines and requires the same candidates, so the two cannot drift apart.
 */
import { describe, expect, it } from 'vitest';
import { mentionScanText } from '../src/mentions';
import { mentionCandidates as prodCandidates } from '../src/pages/layout';
// @ts-expect-error plain-JS script, typed by this test
import { mentionCandidates as backfillCandidates, scanTexts } from '../scripts/backfill-mentions.mjs';

const prod = (text: string, format = 'markdown') => prodCandidates([mentionScanText(text, format)]);
const backfill = (text: string, format = 'markdown') => backfillCandidates(scanTexts([text], format));

const CASES: [string, string][] = [
  ['plain @ana here', 'markdown'],
  ['code span `@ana` creates nothing', 'markdown'],
  ['```\nfence @ana\n```', 'markdown'],
  ['    indented @ana code', 'markdown'],
  ['[link](https://example.org/@ana) keeps the source, so @ana counts', 'markdown'],
  ['[link](https://github.com/foo/bar) is allowlisted: no @word', 'markdown'],
  ['autolink <https://commonworld.one/@ana> stays clickable, its text still scans', 'markdown'],
  ['autolink <https://example.org/@ana> is shown as written, so @ana counts', 'markdown'],
  ['title for `@ana`', 'text'],
  ['email a@b.com and @deleted-4 and @ana', 'markdown'],
  ['no mentions at all', 'markdown'],
];

describe('backfill-mentions scanner parity with the publish path', () => {
  for (const [text, format] of CASES) {
    it(JSON.stringify(text), () => {
      expect(backfill(text, format)).toEqual(prod(text, format));
    });
  }
});
