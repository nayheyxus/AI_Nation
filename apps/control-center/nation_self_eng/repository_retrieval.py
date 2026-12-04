"""Deterministic lexical/symbol retrieval with exact delivered-source logs."""
from __future__ import annotations

import ast
import hashlib
import json
import re
from pathlib import Path

from nation_self_eng.paths import (ALLOWED_FILES, beneath, is_git_control, is_production_root,
    reparse_in_chain, resolve_no_escape, secret_reason)

READ_DIRS = ('control-center/nation_self_eng/', 'control-center/adapters/',
             'control-center/docs/', 'control-center/tests/')
MAX_FILE_BYTES = 512_000
MAX_FILES = 2048


def digest(data):
    return hashlib.sha256(data).hexdigest()


def units(text):
    """Conservative byte-based budget units, explicitly not actual token usage."""
    return (len(text.encode('utf-8')) + 2) // 3


def terms(text):
    stop = {'the', 'and', 'for', 'with', 'that', 'from', 'this', 'should', 'must', 'case', 'add', 'whether'}
    found = re.findall(r'[A-Za-z_][A-Za-z0-9_]{2,}', text.casefold())
    return sorted({x for t in found for x in (t, *t.split('_')) if len(x) > 2 and x not in stop})


def inventory(source_root):
    root = resolve_no_escape(source_root)
    if is_production_root(root):
        raise ValueError('use_an_exported_source_tree')
    files, omitted = {}, []
    # Walk only known source domains; never traverse runtime data or credentials.
    candidates = set(root / p for p in ALLOWED_FILES)
    for scope in READ_DIRS:
        directory = root / scope
        if directory.is_dir():
            # Path.rglob would follow a directory junction on some hosts.
            import os
            for parent, dirs, names in os.walk(directory, followlinks=False):
                dirs[:] = sorted(d for d in dirs if d not in {'__pycache__', '.git', 'node_modules'}
                    and not secret_reason(Path(parent).relative_to(root) / d)
                    and not reparse_in_chain(Path(parent) / d, stop=root))
                candidates.update(Path(parent) / n for n in names)
    for p in sorted(candidates):
        rel = p.relative_to(root)
        if rel.suffix not in {'.py', '.md', '.json'} or secret_reason(rel) or is_git_control(rel):
            continue
        if not p.is_file() or reparse_in_chain(p, stop=root) or not beneath(p, root):
            continue
        if len(files) >= MAX_FILES or p.stat().st_size > MAX_FILE_BYTES:
            omitted.append(rel.as_posix())
            continue
        data = p.read_bytes()
        try:
            data.decode('utf-8')
        except UnicodeDecodeError:
            omitted.append(rel.as_posix())
            continue
        files[rel.as_posix()] = data
    return files, omitted


def chunks(path, data):
    text = data.decode('utf-8')
    lines = text.splitlines()
    spans = []
    if path.endswith('.py'):
        try:
            tree = ast.parse(text)
            for n in tree.body:
                if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    spans.append((n.lineno, n.end_lineno, n.name))
                elif isinstance(n, ast.ClassDef):
                    spans.append((n.lineno, min(n.lineno+5, n.end_lineno), n.name))
                    spans.extend((m.lineno, m.end_lineno, n.name + '.' + m.name) for m in n.body
                                 if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)))
            imports = [n for n in tree.body if isinstance(n, (ast.Import, ast.ImportFrom))]
            if imports:
                spans.append((min(n.lineno for n in imports), max(n.end_lineno for n in imports), '<imports>'))
        except SyntaxError:
            pass
    if not spans:
        spans = [(i+1, min(i+35, len(lines)), '<text>') for i in range(0, len(lines), 35)]
    for start, end, symbol in spans:
        # Long symbols are split so a relevant body need not disappear behind a header.
        for first in range(start, end+1, 35):
            last = min(first+34, end)
            yield {'path': path, 'symbol': symbol, 'start_line': first, 'end_line': last,
                   'text': '\n'.join(lines[first-1:last]) + '\n', 'source_sha256': digest(data)}


def select(files, query, *, limit=80):
    words = terms(query)
    explicit = {s.casefold().rsplit('.', 1)[-1] for s in re.findall(r'[A-Za-z_][A-Za-z0-9_.]*', query)
                if '_' in s or '.' in s or (s[:1].isupper() and s[1:].islower() is False)}
    ranked = []
    for path, data in sorted(files.items()):
        for c in chunks(path, data):
            body = c['text'].casefold()
            symbol = c['symbol'].casefold()
            matched = [w for w in words if w in body]
            symbol_hits = [w for w in words if w in explicit and w in (symbol, symbol.rsplit('.', 1)[-1])]
            path_hits = [w for w in words if w in path.casefold()]
            score = len(matched) + 40*len(symbol_hits) + 3*len(path_hits)
            if not score:
                continue
            c.update(score=score, reason_selected='; '.join(filter(None, [
                'exact symbol ' + ','.join(symbol_hits) if symbol_hits else '',
                'path terms ' + ','.join(path_hits) if path_hits else '',
                'lexical ' + ','.join(matched[:8]) if matched else ''])))
            ranked.append(c)
    ranked.sort(key=lambda c: (-c['score'], c['path'], c['start_line']))
    chosen = ranked[:limit]
    # Add associated tests and imports for top implementation files.
    seeds = {Path(c['path']).stem for c in ranked[:8] if '/tests/' not in c['path']}
    keys = {(c['path'], c['start_line']) for c in chosen}
    related = []
    for path, data in sorted(files.items()):
        is_test = '/tests/' in path and any(s in Path(path).stem for s in seeds)
        is_seed = Path(path).stem in seeds
        if not (is_test or is_seed):
            continue
        for c in chunks(path, data):
            if (is_test or c['symbol'] == '<imports>') and (path, c['start_line']) not in keys:
                c.update(score=0, reason_selected='nearby test' if is_test else 'imports/dependencies')
                related.append(c)
    # Interleave associated context without removing the strongest direct match.
    return chosen[:4] + related[:4] + chosen[4:]


def compose(files, query, *, system, instructions, context_limit=4096, output_tokens=1400,
            evidence=(), reserve_units=128):
    if not 256 <= output_tokens < context_limit:
        raise ValueError('invalid_output_budget')
    candidates = [dict(c) for c in evidence] + select(files, query)
    messages = [{'role': 'system', 'content': system}, {'role': 'user', 'content': instructions}]
    def used():
        return sum(units(m['content']) + 12 for m in messages)
    input_limit = context_limit - output_tokens - reserve_units
    if used() > input_limit:
        raise ValueError('GOAL_EXCEEDS_CONTEXT_BUDGET')
    supplied, omitted, seen = [], [], set()
    for c in candidates:
        identity = (c['path'], c['start_line'], c['end_line'], c['source_sha256'])
        if identity in seen:
            continue
        seen.add(identity)
        sid = 'S' + str(len(supplied)+1)
        header = f"\n\n[{sid}] {c['path']}:{c['start_line']}-{c['end_line']} {c['symbol']}\n"
        section = header + c['text']
        if used() + units(section) > input_limit:
            omitted.append({'path': c['path'], 'start_line': c['start_line'], 'reason': 'context_budget'})
            continue
        messages[1]['content'] += section
        supplied.append({**c, 'source_id': sid, 'bytes_supplied': len(c['text'].encode('utf-8')),
                         'tokens_est': units(c['text']), 'chunk_sha256': digest(c['text'].encode('utf-8'))})
    serialized = json.dumps(messages, ensure_ascii=False, sort_keys=True)
    return {'messages': messages, 'sources': supplied, 'omitted': omitted,
            'input_tokens_est': used(), 'context_limit': context_limit, 'output_tokens': output_tokens,
            'reserved_overhead_est': reserve_units, 'estimator': 'utf8_bytes_divided_by_3_plus_message_overhead',
            'input_bytes': sum(len(m['content'].encode('utf-8')) for m in messages),
            'messages_sha256': digest(serialized.encode('utf-8'))}
