"""Trusted helpers of the CI forbidden-text check (.github/deploy-tools): site artifact reader, term scan, fail-closed scans.

The site reader writes plain files only (negative fixtures), the scan fails closed and never prints a term, and all
scans of the secret (staging, production) carry --require."""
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





class Workflows(unittest.TestCase):
    def test_every_scan_of_the_secret_fails_closed(self):
        for text in (STAGING, PROD):
            calls = [l for l in code(text).splitlines() if 'scan-private-terms.py' in l]
            self.assertEqual(len(calls), 1)
            self.assertIn('--require', calls[0])




class Reader(unittest.TestCase):
    def tar(self, entries, sha=SHA, with_index=True):
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode='w') as tf:
            def add(name, data=b'x', **kw):
                ti = tarfile.TarInfo(name)
                ti.size = len(data)
                for k, v in kw.items():
                    setattr(ti, k, v)
                tf.addfile(ti, io.BytesIO(data) if ti.isreg() else None)
            if with_index:
                add('assets/index.html', b'<html>')
                add('assets/_headers', b'/*')
            add('meta/sha.txt', (sha + '\n').encode())
            for name, kw in entries:
                add(name, **kw)
        d = tempfile.mkdtemp()
        p = os.path.join(d, 'a.tar')
        Path(p).write_bytes(buf.getvalue())
        return p, os.path.join(d, 'out')

    def run_reader(self, p, out, sha=SHA):
        return subprocess.run([sys.executable, str(TOOLS / 'safe-extract-site.py'), p, out, sha], capture_output=True, text=True)

    def test_good_archive(self):
        p, out = self.tar([('assets/atlas/a.html', {})])
        r = self.run_reader(p, out)
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertTrue(os.path.isfile(os.path.join(out, 'assets', 'atlas', 'a.html')))

    def refused(self, entries, **kw):
        p, out = self.tar(entries, **{k: v for k, v in kw.items() if k in ('sha', 'with_index')})
        r = self.run_reader(p, out, kw.get('expected', SHA))
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('artifact refused', r.stdout)

    def test_negative_fixtures(self):
        self.refused([('assets/link', {'type': tarfile.SYMTYPE, 'linkname': '/etc/passwd', 'size': 0})])
        self.refused([('assets/hard', {'type': tarfile.LNKTYPE, 'linkname': 'assets/index.html', 'size': 0})])
        self.refused([('assets/dev', {'type': tarfile.CHRTYPE, 'size': 0})])
        self.refused([('/abs/file', {})])
        self.refused([('assets/../escape', {})])
        self.refused([('assets/a\\b', {})])
        self.refused([('bundle/index.js', {})])                 # not a top-level folder of this layout
        self.refused([('meta/contact.txt', {})])                # the contact never comes from the artifact
        self.refused([('meta/other', {})])
        self.refused([], sha='c' * 40)                           # artifact of another commit
        self.refused([], with_index=False)                       # no built site
        self.refused([], expected='not-a-sha')

    def test_existing_destination_is_refused(self):
        p, out = self.tar([])
        os.makedirs(out)
        self.assertEqual(self.run_reader(p, out).returncode, 1)


class Scan(unittest.TestCase):
    def scan(self, files, terms, cwd=None, require=True, contact='hello@example.org'):
        td = tempfile.mkdtemp()
        for name, text in files.items():
            p = Path(td, 'assets', name)
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(text, encoding='utf-8')
        Path(td, 'contact.txt').write_text(contact, encoding='utf-8')
        env = dict(os.environ)
        env.pop('CW_PRIVATE_TERMS', None)
        if terms is not None:
            env['CW_PRIVATE_TERMS'] = terms
        args = [sys.executable, str(TOOLS / 'scan-private-terms.py'), str(Path(td, 'assets')), str(Path(td, 'contact.txt'))]
        return subprocess.run(args + (['--require'] if require else []), env=env, cwd=cwd, capture_output=True, text=True)

    def test_hit_fails_and_never_prints_the_term_or_its_context(self):
        r = self.scan({'atlas/a.html': 'before SecretWord after'}, 'secretword')
        self.assertEqual(r.returncode, 1)
        out = r.stdout + r.stderr
        self.assertIn('atlas/a.html', out)
        for leak in ('ecretWord', 'before', 'after'):
            self.assertNotIn(leak, out)

    def test_missing_secret_fails_with_require(self):
        self.assertEqual(self.scan({'a.html': 'x'}, None).returncode, 1)
        self.assertEqual(self.scan({'a.html': 'x'}, '').returncode, 1)

    def test_a_private_terms_file_in_the_checkout_is_not_a_source(self):
        td = tempfile.mkdtemp()
        f = Path(td, 'atlas', 'site', '.private-terms')
        f.parent.mkdir(parents=True)
        f.write_text('needle\n', encoding='utf-8')
        r = self.scan({'a.html': 'a needle here'}, None, cwd=td)
        self.assertEqual(r.returncode, 1)
        self.assertIn('not set', r.stdout)   # failed closed for the missing secret; the file was not used as terms
        r = self.scan({'a.html': 'a needle here'}, 'other', cwd=td)
        self.assertEqual(r.returncode, 0)     # and does not add terms either

    def test_same_files_and_contact_rule_as_check_py(self):
        chk = (ROOT / 'atlas/site/check.py').read_text(encoding='utf-8')
        m = re.search(r"if f\.endswith\(\(([^)]*)\)\) or f in \(([^)]*)\):\n[^\n]*\n[^\n]*\n\s+m = FORBIDDEN_ANY", chk)
        self.assertIsNotNone(m)
        scan = load('scan_private_terms', 'scan-private-terms.py')
        self.assertEqual(tuple(re.findall(r"'([^']+)'", m.group(1))), scan.EXT)
        self.assertEqual(tuple(re.findall(r"'([^']+)'", m.group(2))), scan.NAMES)
        r = self.scan({'a.html': 'mail hello@example.org'}, 'example')
        self.assertEqual(r.returncode, 0)                      # the exempt contact address is removed first, as in check.py
        self.assertEqual(self.scan({'a.html': 'other@example.org'}, 'example').returncode, 1)
        self.assertEqual(self.scan({'a.html': 'x'}, 'x', contact='not an email; x').returncode, 1)


if __name__ == '__main__':
    unittest.main()
