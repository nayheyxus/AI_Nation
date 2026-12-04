"""I2-B: no prompt-controlled paths, no recursive indexing, no secrets/caches."""
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
import cc_config

# Each source is individually reviewed. Future additions require operator review.
SOURCES = (
    ('facts', 'lab_facts.py', 'curated_facts'),
    ('roadmap', 'AI-NATION-ROADMAP.md', 'roadmap'),
    ('pair-a', 'docs/PAIR-MAGNITUDE-PHASE1A-IMPLEMENTATION.md', 'historical_evidence'),
    ('pair-b', 'docs/PAIR-MAGNITUDE-PHASE1B-INDEPENDENT-REVIEW.md', 'historical_evidence'),
    ('model-lab', 'MODEL-LAB.md', 'model_lab_documentation'),
    # Reviewed SB-1A reader/writer/default/override contract; read as text only.
    ('sb1a-run-root', 'control-center/tests/test_run_root_resolution.py', 'regression_contract'),
)
LOCAL_HINT = re.compile(r'\b(ai nation|our |bakeoff|rocm|vulkan|colin|freetoken|desktop|mcp|48 gb|evidence|benchmark)\b', re.I)
MAX_SOURCE_BYTES = 128_000
MAX_EXCERPT_BYTES = 600
STOPWORDS = frozenset('a actually an and are as at be been being but by can could did do does for from had has have how i if in into is it its may me must my no not of on only or our please should show so some than that the their them then there these they this those to us was we were what when where which who why will with would you your'.split())
GENERIC = frozenset(('ai', 'nation', 'control-center', 'center', 'control', 'evidence', 'exact', 'source', 'document', 'information'))


def terms(text):
    text = text.casefold().replace('\u2011', '-').replace('\u2013', '-')
    # Orthographic aliases for the same artifact, not inferred answer terms.
    text = re.sub(r'\b(?:cc_runs_dir|runs_dir|run[- ]root|runs? directory)\b', 'run-root', text)
    text = re.sub(r'\bcontrol[-_ ]center\b', 'control-center', text)
    tokens = set(re.findall(r'[a-z0-9]+(?:[-_.][a-z0-9]+)*', text))
    # Retain exact symbols and also recognize words inside dotted/snake_case code.
    tokens.update(part for token in tuple(tokens) for part in re.split(r'[_.]', token))
    # Explicit lexical policy: default declarations can answer canonical-root queries.
    if 'default' in tokens: tokens.add('canonical')
    return {t for t in tokens
            if len(t) >= 3 and t not in STOPWORDS}


def _ranked(query, evidence, prior_ids=()):
    wanted = terms(query)
    projects = {t for t in wanted if re.fullmatch(r'[a-z]{2,}-\d+[a-z0-9]*(?:-[a-z0-9]+)*', t)}
    source_terms = {}
    for src in evidence:
        key = src.get('path', src['source_id'])
        source_terms.setdefault(key, set()).update(terms(src['content_excerpt']))
    ranked = []
    for src in evidence:
        overlap = wanted & terms(src['content_excerpt'])
        project_match = projects & source_terms[src.get('path', src['source_id'])]
        # Distinct terms count once; repetition cannot inflate a weak source.
        score = sum(0.25 if t in GENERIC else 8 if re.search(r'[-_.]', t) else 4 for t in overlap - projects)
        prior = src['source_id'].split(':')[0] in prior_ids
        ranked.append((src, overlap, project_match, score, prior))
    ranked.sort(key=lambda r: (-len(r[2]), -r[3], -int(r[4]), r[0]['source_id']))
    return ranked, projects


def rank_evidence(query, evidence):
    # Packing recomputes relevance from excerpts, never a caller's score field.
    # Keep the existing live observation ahead of historical/config evidence.
    live = [s for s in evidence if s.get('type') == 'observed_models']
    local = [s for s in evidence if s.get('type') != 'observed_models']
    ranked = _ranked(query, local)[0]
    return live + _within_sources(query, ranked)


# These are excerpt-shape checks, not authority or semantic fact verification.
PATH_LITERAL = re.compile(r'''(?<![\w/])[A-Za-z]:[\\/][^\s"'`<>),;]+|(?<![\w:/])/(?:[\w.-]+/)*[\w.-]+''')
DEFAULT_VALUE = re.compile(r'\b(?:default|canonical)(?:[ _-]+(?:run[ _-]?)?(?:root|directory|path))?\s*(?:=|:|is\b)', re.I)
SUFFICIENCY_RESERVE = 256  # charged against the existing input budget


def _request(query):
    literals = [literal.rstrip('?.!') for literal in PATH_LITERAL.findall(query)]
    # Backtick-delimited exact values are data to match, never paths to open.
    if re.search(r'\b(?:exact|literal|value)\b', query, re.I):
        literals += re.findall(r'`([^`\n]{1,160})`', query)
    path = bool(re.search(r'\b(?:path|directory|run-root|runs_dir|cc_runs_dir|default root)\b', query, re.I))
    return list(dict.fromkeys(literals)), path


def _fact_key(query, text):
    literals, path = _request(query)
    exact = sum(literal.casefold() in text.casefold() for literal in literals)
    identifiers = re.findall(r'\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b', query)
    return (exact, int(path and bool(PATH_LITERAL.search(text))),
            int(path and bool(DEFAULT_VALUE.search(text))),
            sum(bool(re.search(r'\b'+re.escape(i)+r'\b', text)) for i in identifiers))


def _focus(query, src):
    text = src['content_excerpt']; lines = text.splitlines()
    provenance = re.fullmatch(r'lines (\d+)-(\d+)', src.get('section_chunk', ''))
    if not provenance or len(text.encode()) <= 350: return src
    keys = [_fact_key(query, line) for line in lines]
    anchor = max(range(len(lines)), key=lambda i: keys[i], default=0)
    if not any(keys[anchor][:3]): return src
    # Contiguous lines only; preserve labels that identify examples/test fixtures.
    start, end = max(0, anchor-2), min(len(lines), anchor+3)
    excerpt = '\n'.join(lines[start:end])
    first = int(provenance[1])+start; last = int(provenance[1])+end-1
    return {**src, 'source_id':src['source_id'].split(':')[0]+':'+str(first),
            'section_chunk':f'lines {first}-{last}', 'content_excerpt':excerpt,
            'relevance_reason':'Within-source value window; shared terms: '+', '.join(sorted(terms(query) & terms(excerpt)))}


def _within_sources(query, ranked, all_chunks=None):
    literals, path = _request(query)
    if not literals and not path: return [r[0] for r in ranked]
    # Preserve the existing file order; change only each file's chunk order.
    files = list(dict.fromkeys(r[0]['path'] for r in ranked))
    scores = {r[0]['source_id']:r[3] for r in ranked}
    chunks = all_chunks if all_chunks is not None else [r[0] for r in ranked]
    result = []
    for file in files:
        group = [src for src in chunks if src['path']==file]
        group.sort(key=lambda src: (*(-v for v in _fact_key(query, src['content_excerpt'])),
                                   -scores.get(src['source_id'], 0), src['source_id']))
        result.extend(_focus(query, src) for src in group)
    return result


def sufficiency(query, evidence):
    literals, path = _request(query)
    if not literals and not path: return None
    groups = {}
    for src in evidence:
        groups.setdefault(src.get('path', src['source_id'].split(':')[0]), []).append(src['content_excerpt'])
    default = path and bool(re.search(r'\b(?:canonical|default)\b', query, re.I))
    check = ('requested_literals' if literals else 'path_literal') + ('_and_default_declaration' if default else '')
    present = False
    for chunks in groups.values():
        text = '\n'.join(chunks)
        matched = all(literal.casefold() in text.casefold() for literal in literals) if literals else bool(PATH_LITERAL.search(text))
        present = present or (matched and (not default or bool(DEFAULT_VALUE.search(text))))
    return {'status':'CANDIDATE_EVIDENCE' if present else 'INSUFFICIENT_EVIDENCE', 'check':check,
            'note':'Lexical coverage only; examples/test literals do not prove the requested fact. Verify context.'}


def search(query, prior_ids=()):
    base = cc_config.CONTROL_CENTER_DIR.parent.resolve()
    hits = []
    for sid, relative, kind in SOURCES:
        p = base / relative
        # Check every component; symlinks/junctions cannot enlarge the allowlist.
        if not p.resolve().is_relative_to(base) or any(x.is_symlink() or (hasattr(x, 'is_junction') and x.is_junction()) for x in [p, *p.parents] if x != base): continue
        try:
            if p.stat().st_size > MAX_SOURCE_BYTES: continue
            raw = p.read_bytes(); text = raw.decode('utf-8-sig')
        except (OSError, UnicodeError): continue
        stamp = datetime.fromtimestamp(p.stat().st_mtime, timezone.utc).isoformat()
        # Non-overlapping, bounded line chunks; retain exact line provenance.
        lines = text.splitlines(); start = 0
        while start < len(lines):
            chunk = []; size = 0; end = start
            while end < len(lines) and size + len(lines[end].encode()) + 1 <= MAX_EXCERPT_BYTES:
                chunk.append(lines[end]); size += len(lines[end].encode()) + 1; end += 1
            if end == start:
                end += 1; chunk = [lines[start].encode()[:MAX_EXCERPT_BYTES].decode('utf-8', errors='ignore')]
            excerpt = '\n'.join(chunk)
            hits.append({'source_id': sid + ':' + str(start+1), 'path': relative, 'type': kind,
                             'timestamp': stamp, 'section_chunk': f'lines {start+1}-{end}',
                             'provenance': {'sha256': hashlib.sha256(raw).hexdigest(), 'allowlist_id': sid},
                             'freshness': 'file timestamp; historical/config evidence, not live verification',
                             'content_excerpt': excerpt})
            start = end
    ranked, projects = _ranked(query, hits, prior_ids)
    eligible = [r for r in ranked if r[1] - GENERIC and (not projects or r[2])]
    reasons = {r[0]['source_id']:'Distinct lexical matches: '+', '.join(sorted(r[1])) for r in ranked}
    chunks = [{**src, 'relevance_reason':reasons[src['source_id']]} for src in hits]
    if not any(_request(query)):
        return [{**r[0], 'relevance_reason':reasons[r[0]['source_id']]} for r in eligible][:3]
    return _within_sources(query, eligible, chunks)[:3]
