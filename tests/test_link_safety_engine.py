"""atlas/tools/link_safety.py: per-source merge, the any-single-flag rule, auto-removal with a decision record, hold list."""
import json, os, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'atlas' / 'tools'))
import link_safety as ls  # noqa: E402
import trust_check  # noqa: E402

AT = '2026-10-18T04:17:00Z'
SOURCES = [{'id': 'google_safe_browsing', 'name': 'Google Safe Browsing', 'covers': '', 'url': 'https://transparencyreport.google.com/safe-browsing/search', 'terms': ''},
           {'id': 'scamsniffer', 'name': 'ScamSniffer scam-database', 'covers': '', 'url': 'https://github.com/scamsniffer/scam-database', 'terms': ''}]


def src(name, verdict, **kw):
    return {'name': name, 'verdict': verdict, 'checked_at': AT, 'evidence_url': f'https://evidence.example/{name}', **kw}


def engine(results):
    return {'engine': 'Commonworld trust engine', 'engine_version': '0.1.0', 'run_started_at': AT, 'run_at': AT, 'sources': SOURCES,
            'results': {d: {'domain': d, 'status': 'x', 'sources': s} for d, s in results.items()}}


class Merge(unittest.TestCase):
    def test_any_single_flag_is_flagged(self):
        r = ls.merge_host({'sources': [src('google_safe_browsing', 'clean'), src('scamsniffer', 'flagged', detail='listed as bad.example')]}, None)
        self.assertEqual(r['status'], 'flagged')
        self.assertEqual(r['flagged_by'], ['scamsniffer'])

    def test_errored_source_keeps_previous_answer(self):
        prev = {'sources': [src('google_safe_browsing', 'flagged', detail='social_engineering'), src('scamsniffer', 'clean')]}
        r = ls.merge_host({'sources': [src('google_safe_browsing', 'no_data', error='HTTP 429'), src('scamsniffer', 'clean')]}, prev)
        self.assertEqual(r['status'], 'flagged', 'a network error must never hide an earlier flag')
        self.assertTrue(r['sources'][0]['stale'])
        self.assertIn('HTTP 429', r['error'])

    def test_no_answer_at_all_is_no_data(self):
        r = ls.merge_host({'sources': [src('google_safe_browsing', 'no_data', error='x'), src('scamsniffer', 'no_data', error='y')]}, None)
        self.assertEqual(r['status'], 'no_data')


class Apply(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        d = Path(self.td.name)
        self.snap, self.removed, self.tags, self.hold, self.out, self.eng, self.act = (d / n for n in
            ('snapshot-verified-x.json', 'removed.json', 'tags.json', 'hold.json', 'link-safety.json', 'eng.json', 'actions.json'))
        self.snap.write_text(json.dumps({'count': 3, 'platforms': [
            {'slug': 'good', 'canonical_url': 'https://good.example/'},
            {'slug': 'bad', 'canonical_url': 'https://bad.example/', 'claims': [{'source_url': 'https://good.example/doc'}]},
            {'slug': 'held', 'canonical_url': 'https://held.example/'}]}))
        self.removed.write_text(json.dumps({'removed': [], 'decisions': []}))
        self.tags.write_text(json.dumps({'tags': {'good': ['a'], 'bad': ['b'], 'held': ['c']}}))
        self.hold.write_text(json.dumps({'hold': ['held.example']}))
        self.eng.write_text(json.dumps(engine({
            'good.example': [src('google_safe_browsing', 'clean'), src('scamsniffer', 'clean')],
            'bad.example': [src('google_safe_browsing', 'clean'), src('scamsniffer', 'flagged', detail='listed as bad.example')],
            'held.example': [src('google_safe_browsing', 'flagged', detail='malware'), src('scamsniffer', 'clean')]})))

    def tearDown(self):
        self.td.cleanup()

    def run_tool(self, *extra):
        return ls.main(['--data', str(self.snap), '--removed', str(self.removed), '--tags', str(self.tags), '--hold', str(self.hold),
                        '--out', str(self.out), '--report-in', str(self.eng), '--actions-out', str(self.act), *extra])

    def test_report_only_without_apply(self):
        self.assertEqual(self.run_tool(), 1)
        rep = json.loads(self.out.read_text())
        self.assertEqual(rep['flagged'], ['bad.example', 'held.example'])
        self.assertEqual(len(json.loads(self.snap.read_text())['platforms']), 3, 'nothing removed without --apply')
        self.assertEqual(rep['hosts']['bad.example']['sources'][1]['evidence_url'], 'https://evidence.example/scamsniffer')

    def test_apply_removes_flagged_entry_with_decision_and_respects_hold(self):
        self.assertEqual(self.run_tool('--apply'), 1)
        snap = json.loads(self.snap.read_text())
        self.assertEqual([c['slug'] for c in snap['platforms']], ['good', 'held'])
        self.assertEqual(snap['count'], 2)
        rd = json.loads(self.removed.read_text())
        self.assertEqual(rd['removed'], [{'slug': 'bad', 'host': 'bad.example', 'removed_on': '2026-10-18', 'reason': 'scamsniffer'}])
        d = rd['decisions'][0]
        self.assertEqual((d['action'], d['slug'], d['host'], d['by'], d['on']), ('remove', 'bad', 'bad.example', 'hark', '2026-10-18'))
        self.assertEqual(d['reason'], 'ScamSniffer scam-database flagged the domain (listed)')
        self.assertNotIn('bad.example', d['reason'], 'the decision log never prints a removed host as text')
        self.assertEqual(d['evidence'], 'https://evidence.example/scamsniffer')
        self.assertNotIn('bad', json.loads(self.tags.read_text())['tags'])
        rep = json.loads(self.out.read_text())
        self.assertIn('bad.example', rep['removed_hosts'])
        self.assertNotIn('bad.example', rep['hosts'])
        self.assertEqual(rep['hosts']['good.example']['entries'], ['good'])
        self.assertEqual(rep['flagged'], ['held.example'], 'held host stays flagged and published, not removed')
        act = json.loads(self.act.read_text())
        self.assertEqual([a['slug'] for a in act['removed']], ['bad'])
        self.assertEqual(act['held'], ['held.example'])
        # the decision passes the existing trust contract
        roles = json.load(open(ROOT / 'atlas' / 'data' / 'trust-roles.json'))
        self.assertEqual(trust_check.check(roles, rd, rep), [])

    def test_apply_twice_is_idempotent(self):
        self.run_tool('--apply'); self.run_tool('--apply')
        self.assertEqual(len(json.loads(self.removed.read_text())['decisions']), 1)

    def test_clean_run_exits_0_and_changes_nothing(self):
        self.eng.write_text(json.dumps(engine({h: [src('google_safe_browsing', 'clean'), src('scamsniffer', 'clean')]
                                               for h in ('good.example', 'bad.example', 'held.example')})))
        self.assertEqual(self.run_tool('--apply'), 0)
        self.assertEqual(len(json.loads(self.snap.read_text())['platforms']), 3)


class OwnDomainTrustHold(unittest.TestCase):
    """A flag on our own domain is a hold, not a removal and not a failed run; any other domain keeps the rule."""
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        d = self.d = Path(self.td.name)
        (d / 'cat').mkdir()
        (d / 'cat' / 'snapshot.json').write_text(json.dumps({'count': 2, 'platforms': [
            {'slug': 'ours', 'canonical_url': 'https://ours.example/'},
            {'slug': 'other', 'canonical_url': 'https://other.example/'}]}))
        (d / 'cat' / 'overviews.json').write_text(json.dumps({'cards': {'ours': {
            'sources': ['https://docs.example/'],
            'trials': [{'performed_at': '2026-12-15T00:00:00Z', 'service': 'Fixture', 'action': 'Read', 'result': 'PASS',
                        'access': 'public', 'proof_url': 'https://commonworld.one/posts/480', 'cost': None}]}}}))
        (d / 'cat' / 'limitations.json').write_text(json.dumps({'cards': {'other': {'sources': ['https://other.example/']}}}))
        (d / 'removed.json').write_text(json.dumps({'removed': [], 'decisions': []}))
        (d / 'hold.json').write_text(json.dumps({'hold': []}))

    def tearDown(self):
        self.td.cleanup()

    def run_tool(self, flagged):
        hosts = ('ours.example', 'other.example', 'docs.example', 'commonworld.one')
        (self.d / 'eng.json').write_text(json.dumps(engine(
            {h: [src('google_safe_browsing', 'flagged' if h in flagged else 'clean'), src('scamsniffer', 'clean')] for h in hosts})))
        return ls.main(['--catalogue-dir', str(self.d / 'cat'), '--curation-dir', str(self.d),
                        '--removed', str(self.d / 'removed.json'), '--hold', str(self.d / 'hold.json'),
                        '--tags', str(self.d / 'absent.json'), '--out', str(self.d / 'ls.json'),
                        '--report-in', str(self.d / 'eng.json'), '--actions-out', str(self.d / 'act.json'), '--apply'])

    def test_own_domain_flag_keeps_the_entries_and_does_not_fail_the_run(self):
        self.assertEqual(self.run_tool({'commonworld.one'}), 0, 'a flag on our own domain must not turn the run red')
        self.assertEqual(json.loads((self.d / 'removed.json').read_text())['removed'], [], 'nothing is removed')
        self.assertEqual(json.loads((self.d / 'cat' / 'snapshot.json').read_text())['count'], 2)
        rep = json.loads((self.d / 'ls.json').read_text())
        self.assertEqual([x['host'] for x in rep['trust_hold']], ['commonworld.one'])
        hold = rep['trust_hold'][0]
        self.assertEqual(hold['entries'], ['ours'])
        self.assertEqual(hold['flagged_by'], ['google_safe_browsing'])
        self.assertEqual(hold['evidence'], ['https://evidence.example/google_safe_browsing'])
        self.assertIn('Google Safe Browsing flagged the domain', hold['reason'])
        self.assertEqual(rep['hosts']['commonworld.one']['status'], 'flagged')
        self.assertIn('our own domain', rep['hosts']['commonworld.one']['trust_hold'])
        self.assertIn('commonworld.one', rep['flagged'], 'the flag stays visible in the report')
        act = json.loads((self.d / 'act.json').read_text())
        self.assertEqual(act['removed'], [])
        self.assertEqual([x['host'] for x in act['own_hold']], ['commonworld.one'])

    def test_third_party_flag_still_removes_and_our_own_flag_only_holds(self):
        self.assertEqual(self.run_tool({'commonworld.one', 'other.example'}), 1, 'a third-party flag still fails the run')
        self.assertEqual([r['slug'] for r in json.loads((self.d / 'removed.json').read_text())['removed']], ['other'])
        rep = json.loads((self.d / 'ls.json').read_text())
        self.assertEqual([x['host'] for x in rep['trust_hold']], ['commonworld.one'])
        self.assertEqual(rep['hosts']['commonworld.one']['entries'], ['ours'])
        act = json.loads((self.d / 'act.json').read_text())
        self.assertEqual([a['slug'] for a in act['removed']], ['other'])
        self.assertEqual([x['host'] for x in act['own_hold']], ['commonworld.one'])

    def test_a_host_under_our_domain_is_held_too(self):
        (self.d / 'cat' / 'overviews.json').write_text(json.dumps({'cards': {'ours': {
            'sources': ['https://docs.example/'],
            'trials': [{'performed_at': '2026-12-15T00:00:00Z', 'service': 'Fixture', 'action': 'Read', 'result': 'PASS',
                        'access': 'public', 'proof_url': 'https://staging.commonworld.one/posts/480', 'cost': None}]}}}))
        (self.d / 'eng.json').write_text(json.dumps(engine({
            'ours.example': [src('google_safe_browsing', 'clean')], 'other.example': [src('google_safe_browsing', 'clean')],
            'docs.example': [src('google_safe_browsing', 'clean')], 'staging.commonworld.one': [src('google_safe_browsing', 'flagged')]})))
        code = ls.main(['--catalogue-dir', str(self.d / 'cat'), '--curation-dir', str(self.d),
                        '--removed', str(self.d / 'removed.json'), '--hold', str(self.d / 'hold.json'),
                        '--tags', str(self.d / 'absent.json'), '--out', str(self.d / 'ls.json'),
                        '--report-in', str(self.d / 'eng.json'), '--actions-out', str(self.d / 'act.json'), '--apply'])
        self.assertEqual(code, 0)
        self.assertEqual(json.loads((self.d / 'removed.json').read_text())['removed'], [])
        self.assertEqual([x['host'] for x in json.loads((self.d / 'ls.json').read_text())['trust_hold']], ['staging.commonworld.one'])


class CardsV2Curation(unittest.TestCase):
    """Cards v2 curation records (first task, keys and books, evidence levels) are slug-keyed and live next to the snapshot."""
    def setUp(self):
        self.td = tempfile.TemporaryDirectory()
        d = self.d = Path(self.td.name)
        (d / 'snapshot-verified-x.json').write_text(json.dumps({'count': 2, 'platforms': [
            {'slug': 'good', 'canonical_url': 'https://good.example/'},
            {'slug': 'task', 'canonical_url': 'https://task.example/'}]}))
        (d / 'removed.json').write_text(json.dumps({'removed': [], 'decisions': []}))
        (d / 'hold.json').write_text(json.dumps({'hold': []}))
        (d / 'first-tasks.json').write_text(json.dumps({'_help': 'x', 'tasks': {'task': {
            'title': 'Run it', 'source_url': 'https://proposal.example/p', 'steps': ['Read https://docs.example/a, then go on.'],
            'code': {'url': 'https://payload.example/s.py', 'filename': 's.py'}}}}, indent=1))
        (d / 'keys-and-books.json').write_text(json.dumps({'_help': 'x', 'org_names': {}, 'entries': {
            'task': {'keys': {'value': 'operator'}}, 'good': {'keys': {'value': 'operator'}}}}, indent=1))
        (d / 'evidence-levels.json').write_text(json.dumps({'_doc': 'x', 'overrides': {
            'task': [{'source_url': 'https://task.example/s', 'evidence_level': 1}]}}, indent=1))

    def tearDown(self):
        self.td.cleanup()

    def run_tool(self, flagged, *extra):
        hosts = ('good.example', 'task.example', 'proposal.example', 'docs.example', 'payload.example')
        (self.d / 'eng.json').write_text(json.dumps(engine({h: [src('google_safe_browsing', 'flagged' if h == flagged else 'clean'),
                                                                 src('scamsniffer', 'clean')] for h in hosts})))
        return ls.main(['--data', str(self.d / 'snapshot-verified-x.json'), '--removed', str(self.d / 'removed.json'),
                        '--tags', str(self.d / 'none.json'), '--hold', str(self.d / 'hold.json'), '--out', str(self.d / 'ls.json'),
                        '--report-in', str(self.d / 'eng.json'), '--actions-out', str(self.d / 'act.json'), *extra])

    def test_first_task_hosts_are_checked(self):
        self.run_tool(None)
        hosts = json.loads((self.d / 'ls.json').read_text())['hosts']
        for h in ('proposal.example', 'docs.example', 'payload.example'):
            self.assertEqual(hosts[h]['entries'], ['task'], h)

    def test_flagged_download_host_removes_the_card_and_prunes_its_curation(self):
        self.assertEqual(self.run_tool('payload.example', '--apply'), 1)
        self.assertEqual([c['slug'] for c in json.loads((self.d / 'snapshot-verified-x.json').read_text())['platforms']], ['good'])
        self.assertEqual(json.loads((self.d / 'first-tasks.json').read_text())['tasks'], {})
        self.assertEqual(list(json.loads((self.d / 'keys-and-books.json').read_text())['entries']), ['good'])
        self.assertEqual(json.loads((self.d / 'evidence-levels.json').read_text())['overrides'], {})
        self.assertEqual(json.loads((self.d / 'keys-and-books.json').read_text())['_help'], 'x', 'other keys are kept')
        rep = json.loads((self.d / 'ls.json').read_text())
        self.assertIn('payload.example', rep['removed_hosts'])
        self.assertNotIn('proposal.example', rep['hosts'], 'hosts linked only by the removed card are no longer published')
        act = json.loads((self.d / 'act.json').read_text())['removed']
        self.assertEqual([(a['slug'], a['curation_pruned']) for a in act],
                         [('task', ['first-tasks.json', 'keys-and-books.json', 'evidence-levels.json'])])

    def test_clean_run_leaves_curation_untouched(self):
        before = {f: (self.d / f).read_text() for f in ('first-tasks.json', 'keys-and-books.json', 'evidence-levels.json')}
        self.assertEqual(self.run_tool(None, '--apply'), 0)
        self.assertEqual({f: (self.d / f).read_text() for f in before}, before)


if __name__ == '__main__':
    unittest.main()
