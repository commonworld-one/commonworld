"""Catalogue safety projections. Source records and review bindings stay immutable."""
from urllib.parse import urlsplit

# Our own domain. A flag on it never removes an entry and never stops a build: the daily
# check holds the linked entries and puts the decision to the maintainer, while a flag on
# any other domain keeps the automatic rule. Both sides read this one definition, the same
# way they read required_hosts (atlas/CURATION.md#link-safety).
OWN_DOMAIN = 'commonworld.one'
OWN_HOSTS = frozenset({OWN_DOMAIN, 'www.' + OWN_DOMAIN})


def is_own_host(h):
    """True for our own domain and every host under it (www., staging., ...)."""
    h = (h or '').strip().lower().removeprefix('www.').rstrip('.')
    return h == OWN_DOMAIN or h.endswith('.' + OWN_DOMAIN)


def host(url):
    """The key a safety answer is stored under: lower case, no leading www., no trailing dot."""
    try:
        return (urlsplit(url).hostname or '').lower().removeprefix('www.').rstrip('.')
    except ValueError:
        return ''


def required_hosts(record, canonical_url):
    """Hosts publication needs a clean safety answer for, for one current card.

    Both sides read this one definition: the publication gate (atlas/site/overviews.py
    attach) refuses a card whose host has no clean result, and the daily check
    (atlas/tools/link_safety.py) asks the trust engine about the hosts to store. A set
    defined twice drifts: the gate kept asking about a card's actual-use evidence URL
    while the check never queried it (AgentJam, 2026-12-18).

    Our own hosts are included: a card may cite Commonworld itself as the evidence of an
    actual use, and publication requires a clean answer for every host it cites.
    """
    urls = [canonical_url, *(record.get('sources') or []),
            *(t.get('proof_url') for t in record.get('trials') or [])]
    return sorted({h for h in (host(u) for u in urls if isinstance(u, str) and u) if h})


def active_document(doc, gone):
    """Suppress only explicit safety-removed IDs, never other unknown IDs."""
    out = dict(doc)
    out['cards'] = {s: r for s, r in doc.get('cards', {}).items() if s not in gone}
    return out


def current_links(record):
    """Public current fields only, not internal history or review correspondence."""
    fields = ('text', 'sources', 'trials', 'screenshot')
    shot_fields = ('source_url',)
    out = {k: record[k] for k in fields if k in record}
    if isinstance(out.get('trials'), list):
        out['trials'] = [{k: t[k] for k in ('performed_at', 'service', 'action', 'result', 'access', 'proof_url', 'cost') if k in t} for t in out['trials']]
    if isinstance(out.get('screenshot'), dict):
        out['screenshot'] = {k: out['screenshot'][k] for k in shot_fields if k in out['screenshot']}
    return out


def verify_source_package(catalogue, directory, removed):
    """Prove exact preserved captures when safety suppression publishes zero previews.

    No fetch, no bypass for an empty/unavailable package. Every selected source
    image is still required even when its entry is removed from output.
    """
    import hashlib
    import json
    import re
    from pathlib import Path
    if not directory:
        raise ValueError('source capture package unavailable')
    cat, folder = Path(catalogue), Path(directory)
    manifest = folder / 'manifest.json'
    binding = json.loads((cat / 'image-binding.json').read_text())
    if hashlib.sha256(manifest.read_bytes()).hexdigest() != binding['manifest_sha256']:
        raise ValueError('exact source capture manifest binding mismatch')
    rows = json.loads(manifest.read_text())['screens']
    records = json.loads((cat / 'overviews.json').read_text())['cards']
    selected = json.loads((cat / 'selection.json').read_text())['slugs']
    if not selected or len(selected) != len(set(selected)) or set(selected) != set(records) or not set(selected) <= set(removed):
        raise ValueError('zero published previews require explicit removal of every selected overview')
    for slug in selected:
        if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,80}', slug):
            raise ValueError('invalid source image ID')
        row, ref = rows[slug], records[slug]['screenshot']
        if row.get('file') != slug + '.webp':
            raise ValueError('invalid source image file')
        image = (folder / (slug + '.webp')).read_bytes()
        if hashlib.sha256(image).hexdigest() != row.get('sha256'):
            raise ValueError('missing or changed exact source image: ' + slug)
        if (image[:4] != b'RIFF' or image[8:12] != b'WEBP'
                or (row.get('width'), row.get('height')) != (1200, 750)):
            raise ValueError('invalid source WebP: ' + slug)
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z', str(row.get('captured_at'))) or not str(row.get('source_url', '')).startswith('https://'):
            raise ValueError('invalid source capture metadata: ' + slug)
        if any(ref.get(k) != row.get(k) for k in ('sha256', 'source_url', 'captured_at')):
            raise ValueError('source image metadata differs: ' + slug)
    return True
