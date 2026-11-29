"""link-safety.yml holds CW_PRIVATE_TERMS and pushes to main: it runs only from main. check.py never prints matched text."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LS = (ROOT / '.github/workflows/link-safety.yml').read_text(encoding='utf-8')
CHECK = (ROOT / 'atlas/site/check.py').read_text(encoding='utf-8')


class LinkSafetyGuard(unittest.TestCase):
    def test_job_runs_only_on_main(self):
        job = LS.split('\njobs:\n', 1)[1]
        head = job.split('    steps:', 1)[0]
        self.assertIn("if: github.ref == 'refs/heads/main'", head)
        self.assertEqual(len(re.findall(r'^    if:', head, re.M)), 1)

    def test_schedule_and_dispatch_kept(self):
        self.assertIn("cron: '17 4 * * *'", LS)
        self.assertIn('workflow_dispatch:', LS)

    def test_secret_still_only_in_the_rebuild_step(self):
        self.assertEqual(LS.count('secrets.CW_PRIVATE_TERMS'), 1)
        rebuild = LS.split('name: Rebuild and check after a removal', 1)[1].split('- name: Commit', 1)[0]
        self.assertIn('secrets.CW_PRIVATE_TERMS', rebuild)

    def test_no_event_checkout_override(self):
        self.assertNotIn('github.event.inputs', LS)
        self.assertNotIn('ref: ${{', LS)


class CheckPyRedaction(unittest.TestCase):
    def line(self):
        m = re.search(r"^\s+if m: fails\.append\(f'forbidden text.*\)$", CHECK, re.M)
        self.assertTrue(m)
        return m.group(0)

    def test_message_has_no_match_or_context(self):
        ln = self.line()
        for bad in ('m.group', 'm.start', 'm.end', 'txt['):
            self.assertNotIn(bad, ln)

    def test_real_failure_path_does_not_leak(self):
        """Build the site, plant a file with a term, run the real check.py with that term: it must fail and print no term/context."""
        import os
        import subprocess
        import sys
        site = ROOT / 'atlas' / 'site'
        env = {k: v for k, v in os.environ.items() if k != 'CW_PRIVATE_TERMS'}
        built = subprocess.run([sys.executable, str(site / 'build.py')], cwd=ROOT, env=env, capture_output=True, text=True)
        self.assertEqual(built.returncode, 0, built.stdout[-500:] + built.stderr[-500:])
        planted = site / 'dist' / 'zz-redaction-fixture.txt'
        planted.write_text('alpha-before ZqxLeakTermQ alpha-after\n', encoding='utf-8')
        try:
            env['CW_PRIVATE_TERMS'] = 'ZqxLeakTerm[A-Za-z]'
            run = subprocess.run([sys.executable, str(site / 'check.py')], cwd=ROOT, env=env, capture_output=True, text=True)
        finally:
            planted.unlink()
        out = run.stdout + run.stderr
        self.assertNotEqual(run.returncode, 0)
        self.assertIn('forbidden text in zz-redaction-fixture.txt', out)
        for leak in ('ZqxLeakTerm', 'alpha-before', 'alpha-after'):
            self.assertNotIn(leak, out)

    def test_other_consumers_listed(self):
        for f in ('refresh.yml', 'link-safety.yml'):
            self.assertIn('atlas/site/check.py', (ROOT / '.github/workflows' / f).read_text(encoding='utf-8'))


if __name__ == '__main__':
    unittest.main()
