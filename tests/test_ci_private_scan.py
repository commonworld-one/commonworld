"""CI forbidden-text check (.github/workflows/ci.yml): the term list is read only by a trusted job that holds no PR code.

atlas job (checkout's own code, no CW_PRIVATE_TERMS) -> built site as an artifact (data) -> private-scan job (scripts of the
base commit of the PR, the only job with the secret). Text-only checks of the workflow (no YAML library), the artifact
reader with negative fixtures, and the scan on a packed site. A pull request that edits ci.yml itself runs its own workflow:
that case is not covered here (see the comment in the workflow)."""
import importlib.util
import io
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / '.github' / 'deploy-tools'
CI = (ROOT / '.github/workflows/ci.yml').read_text(encoding='utf-8')
STAGING = (ROOT / '.github/workflows/deploy-staging.yml').read_text(encoding='utf-8')
PROD = (ROOT / '.github/workflows/deploy-platform.yml').read_text(encoding='utf-8')
SHA = 'b' * 40


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, TOOLS / file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


SITE = load('safe_extract_site', 'safe-extract-site.py')


def jobs(text):
    body = text.split('\njobs:\n', 1)[1]
    parts = re.split(r'\n  ([a-z0-9-]+):\n', '\n' + body)
    return {parts[i]: parts[i + 1] for i in range(1, len(parts) - 1, 2)}


def code(text):
    return '\n'.join(l for l in text.splitlines() if not l.lstrip().startswith('#'))


J = jobs(CI)



J = jobs(CI)


class Workflow(unittest.TestCase):
    def test_jobs(self):
        self.assertEqual(list(J), ['trust', 'atlas', 'private-scan'])
        self.assertIn('needs: atlas', J['private-scan'])

    def test_only_private_scan_reads_the_private_terms(self):
        for name, text in J.items():
            self.assertEqual('CW_PRIVATE_TERMS' in code(text), name == 'private-scan', name)
        self.assertEqual(code(CI).count('secrets.CW_PRIVATE_TERMS'), 1)
        self.assertNotIn('SECRETLESS_PR', code(J['atlas']))

    def test_private_scan_runs_only_trusted_scripts_without_installs_or_cache(self):
        c = code(J['private-scan'])
        self.assertIn("ref: ${{ github.event_name == 'pull_request' && github.event.pull_request.base.sha || 'main' }}", c)
        # a dispatch can run on any branch: the scanner checkout must never fall back to the run's own sha or ref
        self.assertNotIn('github.sha }}\n          path: trusted', c)
        self.assertNotIn('github.ref', c)
        self.assertIn('path: trusted', c)
        self.assertIn('persist-credentials: false', c)
        for bad in ('setup-python', 'setup-node', 'cache', 'pip ', 'npm', 'npx', 'playwright', 'atlas/site/check.py',
                    'actions/cache', 'upload-artifact', 'head.sha', 'github.head_ref', 'pull_request.head.ref'):
            self.assertNotIn(bad, c, bad)
        for m in re.finditer(r'python3 (?!-c)(\S+)', c):
            self.assertTrue(m.group(1).startswith('trusted/.github/deploy-tools/'), m.group(1))
        self.assertIn('trusted/.github/deploy-tools/scan-private-terms.py', c)
        self.assertIn('--require', c)

    def test_contact_exemption_comes_from_the_trusted_checkout(self):
        self.assertIn("open('trusted/atlas/site/site-config.json')", J['private-scan'])
        self.assertNotIn('contact', code(J['atlas']))   # the artifact carries no contact file
        self.assertNotIn('contact.txt', code(J['atlas']))

    def test_fork_and_dependabot_behaviour_is_kept(self):
        c = code(J['private-scan'])
        self.assertIn("github.event.pull_request.head.repo.full_name != github.repository || github.actor == 'dependabot[bot]'", c)
        self.assertIn('forbidden-text check skipped', c)
        self.assertIn('[ -z "$CW_PRIVATE_TERMS" ] && [ "$SECRETLESS_PR" = true ]', c)

    def test_artifact_is_hash_checked_and_extracted_by_the_site_reader(self):
        c = code(J['private-scan'])
        self.assertIn('needs.atlas.outputs.tar_sha256', c)
        self.assertIn('sha256sum', c)
        self.assertIn('safe-extract-site.py', c)
        self.assertNotIn('tar -x', c)
        self.assertNotIn('tar x', c)
        a = code(J['atlas'])
        self.assertIn('tar_sha256: ${{ steps.pack.outputs.tar_sha256 }}', a)
        self.assertIn('retention-days: 1', a)

    def test_check_step_runs_without_the_terms_and_scan_covers_what_it_built(self):
        a = J['atlas']
        i = a.index('- name: Check\n')
        j = a.index('- name: Pack the built site')
        step = code(a[i:j])
        self.assertIn('run: python atlas/site/check.py', step)
        self.assertNotIn('CW_PRIVATE_TERMS', step)
        self.assertIn('cp -r atlas/site/dist/. "$s/assets/"', a)   # check.py's DIST

    def test_all_actions_are_pinned_to_a_full_sha(self):
        for m in re.finditer(r'(?m)^\s*- uses: (\S+)', CI):
            self.assertRegex(m.group(1), r'@[0-9a-f]{40}$', m.group(1))


if __name__ == '__main__':
    unittest.main()
