"""scripts/ci/backup-health.sh: the alert lifecycle, driven by a fake gh.

The script is the only thing that writes (an issue, and the label it needs); the backup state comes from
STATUS_JSON so no network and no real repository is involved. Every case checks both the exit status and
exactly which gh calls happened, because a dry run that still writes is the failure this guards.
"""
import json
import os
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / 'scripts' / 'ci' / 'backup-health.sh'

FAKE_GH = r'''#!/usr/bin/env python3
"""Records every gh call; answers the two read queries the script makes from the environment."""
import os, sys

args = sys.argv[1:]
with open(os.environ['FAKE_GH_LOG'], 'a') as fh:
    fh.write(' '.join(args) + '\n')
labels = [x for x in os.environ.get('FAKE_GH_LABELS', '').split() if x]
issues = [x for x in os.environ.get('FAKE_GH_ISSUES', '').split() if x]
if args[:2] == ['label', 'list']:
    print('\n'.join(labels))
elif args[:2] == ['issue', 'list']:
    if os.environ.get('FAKE_GH_FAIL_LIST') == '1':
        print('HTTP 502: Bad Gateway', file=sys.stderr)
        sys.exit(1)
    print('\n'.join(issues))
sys.exit(0)
'''

HEALTHY = {
    'healthy': True,
    'problems': [],
    'backups': [{'key': 'prod/d1/2026-12-23T030010Z.sql.gz', 'total_rows': 235847}],
    'latest_check': {'ok': True, 'checked_at': '2026-12-21T04:00:00Z'},
}
UNHEALTHY = {
    'healthy': False,
    'problems': ['newest backup older than 36 h'],
    'backups': [{'key': 'prod/d1/2026-12-20T030010Z.sql.gz', 'total_rows': 207591}],
    'latest_check': {'ok': False, 'checked_at': '2026-12-20T04:00:00Z'},
}


class BackupHealth(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix='backup-health-'))
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        bin_dir = self.tmp / 'bin'
        bin_dir.mkdir()
        gh = bin_dir / 'gh'
        gh.write_text(FAKE_GH)
        gh.chmod(gh.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
        self.log = self.tmp / 'gh.log'
        self.log.write_text('')

    def run_script(self, status=None, key='admin-key', dry_run=None, labels=(), issues=(), fail_list=False):
        env = {
            'PATH': f'{self.tmp / "bin"}:{os.environ["PATH"]}',
            'REPO': 'commonworld-one/commonworld',
            'FAKE_GH_LOG': str(self.log),
            'FAKE_GH_LABELS': ' '.join(labels),
            'FAKE_GH_ISSUES': ' '.join(issues),
        }
        if key is not None:
            env['CW_API_KEY'] = key
        if status is not None:
            env['STATUS_JSON'] = json.dumps(status)
        if dry_run is not None:
            env['DRY_RUN'] = dry_run
        if fail_list:
            env['FAKE_GH_FAIL_LIST'] = '1'
        return subprocess.run(['bash', str(SCRIPT)], env=env, capture_output=True, text=True, timeout=60)

    def calls(self):
        return [line for line in self.log.read_text().splitlines() if line]

    def writes(self):
        return [c for c in self.calls() if c.split()[:2] in
                (['issue', 'create'], ['issue', 'comment'], ['issue', 'close'], ['label', 'create'])]

    def test_missing_secret_is_a_green_no_op(self):
        r = self.run_script(status=None, key=None)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('secret not configured', r.stdout)
        self.assertEqual(self.calls(), [])

    def test_healthy_without_an_issue_writes_nothing(self):
        r = self.run_script(HEALTHY)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.writes(), [])
        self.assertIn('nothing to do', r.stdout)

    def test_healthy_closes_the_open_issue(self):
        r = self.run_script(HEALTHY, issues=['12'])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(len(self.writes()), 1, self.calls())
        close = self.writes()[0]
        self.assertTrue(close.startswith('issue close 12 '), close)
        self.assertIn('Healthy again', close)

    def test_unhealthy_creates_the_label_then_the_issue(self):
        r = self.run_script(UNHEALTHY, labels=[])
        self.assertEqual(r.returncode, 0, r.stderr)
        creates = self.writes()
        self.assertEqual([c.split()[:2] for c in creates], [['label', 'create'], ['issue', 'create']], self.calls())
        self.assertIn('backup-health', creates[0])
        self.assertIn('--label backup-health', creates[1])
        self.assertIn('newest backup older than 36 h', creates[1])

    def test_unhealthy_does_not_recreate_an_existing_label(self):
        r = self.run_script(UNHEALTHY, labels=['backup-health', 'bug'])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual([c.split()[:2] for c in self.writes()], [['issue', 'create']], self.calls())

    def test_unhealthy_updates_the_open_issue_instead_of_a_second_one(self):
        r = self.run_script(UNHEALTHY, labels=['backup-health'], issues=['12'])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual([c.split()[:3] for c in self.writes()], [['issue', 'comment', '12']], self.calls())
        self.assertIn('still unhealthy', r.stdout)

    def test_a_reply_that_is_not_a_status_fails_closed(self):
        r = self.run_script({'error': 'unauthorized'})
        self.assertEqual(r.returncode, 1)
        self.assertIn('did not answer with a backup status', r.stdout)
        self.assertEqual(self.writes(), [])

    def test_a_failed_lookup_does_not_open_a_second_alert(self):
        r = self.run_script(UNHEALTHY, labels=['backup-health'], fail_list=True)
        self.assertEqual(r.returncode, 1, r.stdout)
        self.assertEqual(self.writes(), [])
        self.assertIn('could not read the open', r.stdout)

    def test_a_failed_restore_check_is_reported_as_false(self):
        status = dict(UNHEALTHY, latest_check={'ok': False, 'checked_at': '2026-12-20T04:00:00Z'})
        r = self.run_script(status, labels=['backup-health'])
        self.assertEqual(r.returncode, 0, r.stderr)
        log = self.log.read_text()
        self.assertEqual(log.count('issue create'), 1, log)
        # the body spans lines, so it is read from the whole log rather than one recorded call
        self.assertIn('ok=false', log)
        self.assertNotIn('ok=none', log)

    def test_dry_run_writes_nothing(self):
        r = self.run_script(UNHEALTHY, labels=[], dry_run='1')
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.writes(), [])
        self.assertIn('[dry-run] gh label create', r.stdout)
        self.assertIn('[dry-run] gh issue create', r.stdout)


if __name__ == '__main__':
    unittest.main()
