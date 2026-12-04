#!/usr/bin/env python3
"""Daily traffic snapshot of commonworld.one from the Cloudflare GraphQL Analytics API (read-only token).

Why: Cloudflare keeps about 30 days of zone analytics on the Free plan. One small JSON file per UTC day keeps the
history. Writes stats/<YYYY-MM-DD>.json into --out (the workflow commits it to the `traffic-stats` branch, never to main).

What is stored (aggregates only, no IPs, no paths, no visitor data):
  - requests for the commonworld.one host (requestSource eyeball only; other sources listed in host_by_request_source) by cache status and by status class, and the top user agents (adaptive, sampled by Cloudflare)
  - zone totals per day (all hosts, including testnet hosts) from the daily rollup
  - eyeball requests by country (ISO code, top 50), by network (ASN number and name, top 50, with a datacenter flag from the
    DATACENTER_ASNS list below) and by path group (/v1, /mcp, /oauth, ...). Paths are only counted into groups here, never stored.
    Own traffic is not subtracted. Each of these three is its own query and its own section, so a dimension Cloudflare does not
    offer on this plan records one error string and the other sections still land.

Env: CLOUDFLARE_ANALYTICS_TOKEN (Zone Analytics Read), CF_ZONE_ID, optional CF_HOST (default commonworld.one).
Usage: traffic_snapshot.py --out DIR [--date YYYY-MM-DD]   (date = the UTC day to snapshot, default yesterday)
A failing query is recorded as an error string in the file (never the token) and the exit code is 1 only when nothing was read.
Re-running a date keeps what an earlier run already stored: a section is replaced only by a successful new read, so a transient failure
never removes metrics that were captured before.
"""
import argparse
import datetime as dt
import json
import os
import sys
import urllib.request

API = 'https://api.cloudflare.com/client/v4/graphql'

HOST_QUERY = """
query($zone: string!, $since: Time!, $until: Time!, $host: string!) {
  viewer { zones(filter: {zoneTag: $zone}) {
    byCache: httpRequestsAdaptiveGroups(limit: 1000, filter: {datetime_geq: $since, datetime_lt: $until, clientRequestHTTPHost: $host}) {
      count
      dimensions { cacheStatus edgeResponseStatus requestSource }
    }
    byAgent: httpRequestsAdaptiveGroups(limit: 40, orderBy: [count_DESC], filter: {datetime_geq: $since, datetime_lt: $until, clientRequestHTTPHost: $host, requestSource: "eyeball"}) {
      count
      dimensions { userAgent }
    }
  } }
}
"""

GEO_QUERY = """
query($zone: string!, $since: Time!, $until: Time!, $host: string!) {
  viewer { zones(filter: {zoneTag: $zone}) {
    byCountry: httpRequestsAdaptiveGroups(limit: 50, orderBy: [count_DESC], filter: {datetime_geq: $since, datetime_lt: $until, clientRequestHTTPHost: $host, requestSource: "eyeball"}) {
      count
      dimensions { clientCountryName }
    }
  } }
}
"""

ASN_QUERY = """
query($zone: string!, $since: Time!, $until: Time!, $host: string!) {
  viewer { zones(filter: {zoneTag: $zone}) {
    byAsn: httpRequestsAdaptiveGroups(limit: 50, orderBy: [count_DESC], filter: {datetime_geq: $since, datetime_lt: $until, clientRequestHTTPHost: $host, requestSource: "eyeball"}) {
      count
      dimensions { clientAsn clientASNDescription }
    }
  } }
}
"""

PATH_QUERY = """
query($zone: string!, $since: Time!, $until: Time!, $host: string!) {
  viewer { zones(filter: {zoneTag: $zone}) {
    byPath: httpRequestsAdaptiveGroups(limit: 5000, orderBy: [count_DESC], filter: {datetime_geq: $since, datetime_lt: $until, clientRequestHTTPHost: $host, requestSource: "eyeball"}) {
      count
      dimensions { clientRequestPath }
    }
  } }
}
"""

# Well-known hosting and cloud networks (hand-kept list of public ASN numbers; a flag, not proof of a bot, and not complete).
# Everything else is "other": home, mobile, office, university or an unlisted host. Add numbers here by hand.
DATACENTER_ASNS = {
    16509: 'Amazon', 14618: 'Amazon', 15169: 'Google', 396982: 'Google Cloud', 8075: 'Microsoft', 8068: 'Microsoft',
    24940: 'Hetzner', 16276: 'OVH', 14061: 'DigitalOcean', 63949: 'Akamai Linode', 20473: 'Vultr', 31898: 'Oracle',
    45102: 'Alibaba Cloud', 132203: 'Tencent Cloud', 51167: 'Contabo', 12876: 'Scaleway', 13335: 'Cloudflare', 54113: 'Fastly',
}

STATIC_EXT = ('.css', '.js', '.mjs', '.map', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg', '.ico', '.woff', '.woff2', '.ttf')
META_PATHS = ('/robots.txt', '/sitemap.xml', '/llms.txt', '/openapi.json', '/favicon.ico')

DAY_QUERY = """
query($zone: string!, $day: Date!) {
  viewer { zones(filter: {zoneTag: $zone}) {
    httpRequests1dGroups(limit: 1, filter: {date: $day}) {
      sum { requests cachedRequests bytes cachedBytes threats }
      uniq { uniques }
    }
  } }
}
"""


def gql(token, query, variables):
    req = urllib.request.Request(API, data=json.dumps({'query': query, 'variables': variables}).encode(),
                                 headers={'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=60) as r:
        body = json.load(r)
    if body.get('errors'):
        raise RuntimeError('; '.join(str(e.get('message', e))[:200] for e in body['errors']))
    return body['data']['viewer']['zones'][0]


def status_class(code):
    return f'{int(code) // 100}xx'


def path_group(path):
    """Coarse group of a request path. Only the group is ever stored, never the path."""
    p = (path or '/').split('?', 1)[0].lower()
    if p == '/v1' or p.startswith('/v1/'):
        return 'v1'
    if p == '/mcp' or p.startswith('/mcp/'):
        return 'mcp'
    if p.startswith('/oauth') or p.startswith('/authorize') or p.startswith('/token') or p.startswith('/register'):
        return 'oauth'
    if p.startswith('/.well-known/'):
        return 'well_known'
    if p == '/api' or p.startswith('/api/'):
        return 'atlas_api'
    if p in META_PATHS or p.startswith('/sitemap'):
        return 'meta'
    if p.endswith(STATIC_EXT):
        return 'static'
    if p.endswith(('.md', '.json', '.txt')):
        return 'text_or_json'
    return 'html'


def rest_of(total, listed):
    """Requests the query limit did not list; None when the day total is unknown (host query failed)."""
    return None if total is None else max(total - listed, 0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('--date')
    a = ap.parse_args()
    token, zone = os.environ.get('CLOUDFLARE_ANALYTICS_TOKEN', ''), os.environ.get('CF_ZONE_ID', '')
    host = os.environ.get('CF_HOST', 'commonworld.one')
    if not token or not zone:
        print('::error::CLOUDFLARE_ANALYTICS_TOKEN or CF_ZONE_ID missing')
        return 1
    day = dt.date.fromisoformat(a.date) if a.date else dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=1)
    since = dt.datetime.combine(day, dt.time(0, 0), dt.timezone.utc)
    until = since + dt.timedelta(days=1)
    path = os.path.join(a.out, 'stats', f'{day.isoformat()}.json')
    out = {}
    if os.path.exists(path):  # keep earlier successful sections of a re-run date
        try:
            with open(path) as f:
                prev = json.load(f)
            if isinstance(prev, dict):
                out = prev
        except (OSError, ValueError):
            out = {}
    out.update({'date': day.isoformat(), 'host': host, 'source': 'Cloudflare GraphQL Analytics (adaptive groups are sampled by Cloudflare)',
                'generated_at': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'), 'errors': []})
    ok = 0
    try:
        z = gql(token, HOST_QUERY, {'zone': zone, 'since': since.strftime('%Y-%m-%dT%H:%M:%SZ'),
                                    'until': until.strftime('%Y-%m-%dT%H:%M:%SZ'), 'host': host})
        cache, classes, total, sources = {}, {}, 0, {}
        for g in z['byCache']:
            n = g['count']
            src = g['dimensions'].get('requestSource') or 'unknown'
            s5 = sources.setdefault(src, {'requests': 0, '5xx': 0})
            s5['requests'] += n
            if status_class(g['dimensions']['edgeResponseStatus']) == '5xx':
                s5['5xx'] += n
            if src != 'eyeball':  # Worker subrequests and other non-visitor sources are counted separately, not as visitor traffic
                continue
            total += n
            cache[g['dimensions']['cacheStatus']] = cache.get(g['dimensions']['cacheStatus'], 0) + n
            c = status_class(g['dimensions']['edgeResponseStatus'])
            classes[c] = classes.get(c, 0) + n
        out['host_requests'] = total  # eyeball (real client) requests only
        out['host_by_request_source'] = dict(sorted(sources.items(), key=lambda kv: -kv[1]['requests']))
        out['host_by_cache_status'] = dict(sorted(cache.items(), key=lambda kv: -kv[1]))
        out['host_by_status_class'] = dict(sorted(classes.items()))
        out['host_top_user_agents'] = [{'user_agent': g['dimensions']['userAgent'][:200], 'requests': g['count']} for g in z['byAgent']]
        ok += 1
    except Exception as e:  # noqa: BLE001
        out['errors'].append(f'host query: {str(e)[:300]}')
    window = {'zone': zone, 'since': since.strftime('%Y-%m-%dT%H:%M:%SZ'), 'until': until.strftime('%Y-%m-%dT%H:%M:%SZ'), 'host': host}
    try:
        z = gql(token, GEO_QUERY, window)
        rows = [((g['dimensions'].get('clientCountryName') or 'unknown'), g['count']) for g in z['byCountry']]
        rest = rest_of(out.get('host_requests'), sum(n for _, n in rows))
        out['host_by_country'] = {'top': [{'country': c, 'requests': n} for c, n in rows], 'other_requests': rest}
        ok += 1
    except Exception as e:  # noqa: BLE001
        out['errors'].append(f'country query: {str(e)[:300]}')
    try:
        z = gql(token, ASN_QUERY, window)
        rows, dc = [], 0
        for g in z['byAsn']:
            d = g['dimensions']
            asn = d.get('clientAsn')
            try:
                asn_num = int(asn)
            except (TypeError, ValueError):
                asn_num = None
            flag = asn_num in DATACENTER_ASNS
            if flag:
                dc += g['count']
            rows.append({'asn': asn_num, 'name': (d.get('clientASNDescription') or '')[:80], 'requests': g['count'], 'datacenter': flag})
        listed = sum(r['requests'] for r in rows)
        out['host_by_asn'] = {'top': rows, 'other_requests': rest_of(out.get('host_requests'), listed),
                              'datacenter_requests_in_top': dc, 'note': 'datacenter = ASN is in the hand-kept DATACENTER_ASNS list'}
        ok += 1
    except Exception as e:  # noqa: BLE001
        out['errors'].append(f'asn query: {str(e)[:300]}')
    try:
        z = gql(token, PATH_QUERY, window)
        groups = {}
        for g in z['byPath']:
            k = path_group(g['dimensions'].get('clientRequestPath'))
            groups[k] = groups.get(k, 0) + g['count']
        listed = sum(groups.values())
        out['host_by_path_group'] = {'groups': dict(sorted(groups.items(), key=lambda kv: -kv[1])),
                                     'not_covered_by_query_limit': rest_of(out.get('host_requests'), listed)}
        ok += 1
    except Exception as e:  # noqa: BLE001
        out['errors'].append(f'path query: {str(e)[:300]}')
    try:
        z = gql(token, DAY_QUERY, {'zone': zone, 'day': day.isoformat()})
        g = (z['httpRequests1dGroups'] or [None])[0]
        if g:
            out['zone_day'] = {**g['sum'], 'uniques': g['uniq']['uniques']}
            ok += 1
        else:
            out['errors'].append('zone day query: no data for this date yet')
    except Exception as e:  # noqa: BLE001
        out['errors'].append(f'zone day query: {str(e)[:300]}')
    os.makedirs(os.path.join(a.out, 'stats'), exist_ok=True)
    with open(path, 'w') as f:
        json.dump(out, f, indent=2, sort_keys=True)
        f.write('\n')
    print(f'wrote {path}: host_requests={out.get("host_requests")} errors={len(out["errors"])}')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
