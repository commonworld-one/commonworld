"""scripts/traffic_snapshot.py with a mocked Cloudflare GraphQL client (offline): aggregation, the UTC day window, partial and
total query failures, re-running a date without losing earlier metrics, and the query variable types."""
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('traffic_snapshot', ROOT / 'scripts/traffic_snapshot.py')
ts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ts)

HOST = {'byCache': [
    {'count': 10, 'dimensions': {'cacheStatus': 'hit', 'edgeResponseStatus': 200, 'requestSource': 'eyeball'}},
    {'count': 5, 'dimensions': {'cacheStatus': 'miss', 'edgeResponseStatus': 200, 'requestSource': 'eyeball'}},
    {'count': 7, 'dimensions': {'cacheStatus': 'dynamic', 'edgeResponseStatus': 404, 'requestSource': 'eyeball'}},
    {'count': 3, 'dimensions': {'cacheStatus': 'dynamic', 'edgeResponseStatus': 503, 'requestSource': 'eyeball'}},
    {'count': 40, 'dimensions': {'cacheStatus': 'none', 'edgeResponseStatus': 502, 'requestSource': 'edgeWorkerFetch'}}],
    'byAgent': [{'count': 9, 'dimensions': {'userAgent': 'A' * 300}}, {'count': 4, 'dimensions': {'userAgent': 'bot/1'}}]}
DAY = {'httpRequests1dGroups': [{'sum': {'requests': 100, 'cachedRequests': 20, 'bytes': 1, 'cachedBytes': 0, 'threats': 0}, 'uniq': {'uniques': 40}}]}


def run(date, out, host=HOST, day=DAY, host_error=None, day_error=None):
    calls = []

    def fake(token, query, variables):
        calls.append((query, variables))
        if 'httpRequestsAdaptiveGroups' in query:
            if host_error:
                raise RuntimeError(host_error)
            return host
        if day_error:
            raise RuntimeError(day_error)
        return day
    env = {'CLOUDFLARE_ANALYTICS_TOKEN': 'secret-token-value', 'CF_ZONE_ID': 'zone123'}
    with mock.patch.dict(os.environ, env), mock.patch.object(ts, 'gql', fake), \
            mock.patch('sys.argv', ['x', '--out', out, '--date', date]):
        code = ts.main()
    path = Path(out) / 'stats' / f'{date}.json'
    return code, (json.loads(path.read_text()) if path.exists() else None), calls


class Snapshot(unittest.TestCase):
    def test_aggregation_and_window(self):
        with tempfile.TemporaryDirectory() as d:
            code, out, calls = run('2026-11-30', d)
        self.assertEqual(code, 0)
        self.assertEqual(out['host_requests'], 25)
        self.assertEqual(out['host_by_cache_status'], {'dynamic': 10, 'hit': 10, 'miss': 5})
        self.assertEqual(out['host_by_status_class'], {'2xx': 15, '4xx': 7, '5xx': 3})
        self.assertEqual(out['host_by_request_source']['edgeWorkerFetch'], {'requests': 40, '5xx': 40})
        self.assertEqual(len(out['host_top_user_agents'][0]['user_agent']), 200)
        self.assertEqual(out['zone_day']['requests'], 100)
        self.assertEqual(out['zone_day']['uniques'], 40)
        self.assertEqual(out['errors'], [])
        host_vars = [v for q, v in calls if 'httpRequestsAdaptiveGroups' in q][0]
        self.assertEqual((host_vars['since'], host_vars['until']), ('2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z'))
        self.assertEqual(host_vars['host'], 'commonworld.one')

    def test_query_variable_types_are_cloudflare_lowercase_string(self):
        for q in (ts.HOST_QUERY, ts.DAY_QUERY):
            self.assertIn('$zone: string!', q)
            self.assertNotIn('String', q)

    def test_partial_failure_is_recorded_and_exit_zero(self):
        with tempfile.TemporaryDirectory() as d:
            code, out, _ = run('2026-11-30', d, host_error='boom host')
        self.assertEqual(code, 0)
        self.assertNotIn('host_requests', out)
        self.assertEqual(out['zone_day']['requests'], 100)
        self.assertEqual(out['errors'], ['host query: boom host'])

    def test_total_failure_exits_one_and_never_stores_the_token(self):
        with tempfile.TemporaryDirectory() as d:
            code, out, _ = run('2026-11-30', d, host_error='a', day_error='b')
        self.assertEqual(code, 1)
        self.assertEqual(len(out['errors']), 2)
        self.assertNotIn('secret-token-value', json.dumps(out))

    def test_rerun_keeps_earlier_metrics_when_a_query_fails(self):
        with tempfile.TemporaryDirectory() as d:
            run('2026-11-30', d)
            code, out, _ = run('2026-11-30', d, host_error='transient')
        self.assertEqual(code, 0)
        self.assertEqual(out['host_requests'], 25)
        self.assertEqual(out['zone_day']['requests'], 100)
        self.assertEqual(out['errors'], ['host query: transient'])

    def test_missing_token_or_zone_fails_closed(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {}, clear=True), \
                mock.patch('sys.argv', ['x', '--out', d, '--date', '2026-11-30']):
            self.assertEqual(ts.main(), 1)
            self.assertFalse((Path(d) / 'stats').exists())

    def test_no_data_for_the_day_is_an_error_not_a_zero(self):
        with tempfile.TemporaryDirectory() as d:
            code, out, _ = run('2026-11-30', d, day={'httpRequests1dGroups': []}, host_error='x')
        self.assertEqual(code, 1)
        self.assertNotIn('zone_day', out)


if __name__ == '__main__':
    unittest.main()
