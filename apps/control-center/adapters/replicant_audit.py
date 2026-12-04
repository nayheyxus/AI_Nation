"""Service change audit job. Read-only work lists over the accepted Gaiia seam.

Imported snapshot bytes stay immutable. Job state, attempts, and bounded
observations live in review.sqlite3 beside the snapshot. The frozen comparator
is not modified: it still reports unknown when no billing fact time exists.
This job classifies autopay, equipment recovery, and one exact visible
work-order type plus status. Any other requested change stays needs-review.
The visible Work orders table is not a complete or newest-first history.
"""
from __future__ import annotations

import csv
import hashlib
import json
import re

from fastapi import HTTPException, Request

from adapters.replicant_r0 import date, now, pairs, refuse_remote_r3

MAX_TEXT = 256 * 1024
MAX_ROWS = 100
RUN_LIMIT = 25
SOURCE_ID = 'operator-work-list'
CAVEAT = ' The provider did not supply a separate billing fact timestamp.'
NOT_ESTABLISHED = 'Account identity matched but available observations do not establish the requested change.'
IDENTITY_REVIEW = {'AMBIGUOUS', 'NO_EXACT_MATCH', 'ACCOUNT_IDENTITY_MISMATCH'}
CONFIRMED_REASONS = {'FACT_FRESHNESS_UNAVAILABLE', 'ACCOUNT_CONFIRMED', 'READ_AVAILABLE', 'READ_DEGRADED'}
EXPECTED_FACT = {
    'autopay': {'on': 'ON', 'off': 'OFF'},
    'recovery': {'arranged': 'ARRANGED', 'completed': 'COMPLETED', 'not_arranged': 'NOT_ARRANGED'},
}
UNAVAILABLE_TEXT = {
    'TAB_NOT_CONNECTED': 'Gaiia account read could not be completed. Connect the Gaiia tab, then retry this item.',
    'TIMEOUT': 'Gaiia account read timed out before a result was saved. It was not verified. Retry when ready.',
    'INVALID_RESULT': 'Gaiia account read returned a result that could not be used. It was not verified. Retry when ready.',
    'BRIDGE_UNAVAILABLE': 'Gaiia account read could not be completed. The read bridge is unavailable. Retry when it is available.',
    'ATTEMPT_INTERRUPTED': 'The read was interrupted before a result was saved. It was not verified. Retry when ready.',
    'EXPLICIT_BINDING_REQUIRED': 'Gaiia account read could not be completed. Bind this item with the existing explicit Gaiia binding, then retry.',
    'BINDING_STALE': 'Gaiia account read could not be completed. The binding is stale. Confirm the account again, then retry.',
}
REVIEW_TEXT = {
    'AMBIGUOUS': 'More than one account matched. Identity was not guessed.',
    'NO_EXACT_MATCH': 'No exact account match. Identity was not guessed.',
    'ACCOUNT_IDENTITY_MISMATCH': 'Account identity was not confirmed. Observations were not attached.',
    'NOT_ESTABLISHED': NOT_ESTABLISHED,
}
WORK_ORDER_ZERO = 'The visible Work orders table did not establish this work type.'
WORK_ORDER_AMBIGUOUS = 'Multiple matching work orders were visible. Review this item manually.'
WORK_ORDER_STATUS = 'The matching work order did not show a concrete status.'
WORK_ORDER_TRUNCATED = 'The visible Work orders table was too large to establish one row.'
WORK_ORDER_MORE_PAGES = "More work-order pages are available, so Replicant couldn't establish one unique work order."
_NON_STATUS = {'unknown', 'n/a', 'na', 'none', '—', '-', '–', '?', 'null', 'undefined'}
CERTAINTY = {'', 'CONFIRMED BY RULES', 'MISSING INFORMATION'}
BANNED = {'__proto__', 'constructor', 'prototype'}


def analyze(item, observation, decision, reason, certainty):
    """Future local analyst seam. The deterministic decision is returned unchanged."""
    return decision, reason, certainty


def _fail(code, errors, status=422):
    raise HTTPException(status, {'code': code, 'errors': errors[:50]})


def _control_free(value):
    return isinstance(value, str) and all(ord(ch) >= 32 for ch in value)


def _collapse(value):
    return ' '.join(value.split())


def _concrete_status(value):
    if not isinstance(value, str) or not _control_free(value):
        return False
    text = _collapse(value)
    return bool(text) and len(text) <= 120 and text.casefold() not in _NON_STATUS


def _same_label(left, right):
    return _collapse(left).casefold() == _collapse(right).casefold()


def _work_order_request(text, line):
    if not re.match(r'(?i)work-order status\b', text):
        return None
    match = re.fullmatch(r'(?i)work-order status:\s*(.+?)\s*=\s*(.+)', text)
    if not match:
        return None, f'row {line}: work-order status requires an exact work type, an equals sign, and an expected status'
    work_type = _collapse(match.group(1))
    status = _collapse(match.group(2))
    if not work_type or len(work_type) > 120 or not _concrete_status(status):
        return None, f'row {line}: work-order status needs a concrete work type and status of at most 120 characters'
    return {'attribute': 'work_order_status', 'canonical': work_type.casefold() + '\n' + status.casefold(),
            'expected': work_type + '\n' + status, 'display': work_type + ' — ' + status,
            'label': 'Work order status', 'check_id': 'ck-work-order-status'}, None


def interpret_expected(expected, line):
    if not isinstance(expected, str) or not _control_free(expected):
        return None, f'row {line}: expected change must be text'
    text = _collapse(expected)
    if not text:
        return None, f'row {line}: expected change is required'
    if len(text) > 300:
        return None, f'row {line}: expected change must be at most 300 characters'
    requested = _work_order_request(text, line)
    if requested is not None:
        return requested
    match = re.fullmatch(r'(?i)(autopay|recovery)\s*[=: ]\s*(on|off|arranged|completed|not[\s_-]*arranged)', text)
    if not match:
        return {'attribute': 'requested_change', 'canonical': text.lower(), 'expected': text, 'display': text,
                'label': 'Requested service change', 'check_id': 'ck-requested'}, None
    attr = match.group(1).lower()
    value = re.sub(r'[\s_-]+', '_', match.group(2).lower())
    if value == 'notarranged':
        value = 'not_arranged'
    if attr == 'autopay' and value not in {'on', 'off'}:
        return None, f'row {line}: autopay must be on or off'
    if attr == 'recovery' and value not in {'arranged', 'completed', 'not_arranged'}:
        return None, f'row {line}: recovery must be arranged, completed, or not arranged'
    label = 'Account autopay' if attr == 'autopay' else 'Account recovery'
    return {'attribute': attr, 'canonical': value, 'expected': value, 'display': attr + ' ' + value.replace('_', ' '),
            'label': label, 'check_id': 'ck-' + attr}, None


def _optional(value, line, field, limit):
    if value is None:
        return '', None
    if not _control_free(value):
        return None, f'row {line}: {field} must be text'
    text = _collapse(value)
    if len(text) > limit:
        return None, f'row {line}: {field} must be at most {limit} characters'
    return text, None


def normalize_row(account, expected, reference, note, line):
    if not isinstance(account, str) or not re.fullmatch(r'[0-9]{1,20}', account.strip()):
        return None, f'row {line}: account must be a string of 1-20 digits'
    interpreted, error = interpret_expected(expected, line)
    if error:
        return None, error
    reference, error = _optional(reference, line, 'reference', 120)
    if error:
        return None, error
    note, error = _optional(note, line, 'note', 1000)
    if error:
        return None, error
    account = account.strip()
    logical = '|'.join((account, interpreted['attribute'], interpreted['canonical'], reference))
    return {'line': line, 'account': account, 'reference': reference, 'note': note, 'logical_key': logical,
            'work_item_id': 'sc-' + hashlib.sha256(logical.encode('utf-8')).hexdigest(), **interpreted}, None


def _reject_duplicates(parsed):
    seen = {}
    errors = []
    for item in parsed:
        previous = seen.get(item['logical_key'])
        if previous is not None:
            errors.append(f'row {item["line"]}: duplicate work item in this list')
        else:
            seen[item['logical_key']] = item['line']
    if errors:
        _fail('INVALID_WORK_LIST', errors)


def parse_rows(rows):
    if not isinstance(rows, list):
        _fail('INVALID_WORK_LIST', ['rows must be a list'])
    if len(rows) > MAX_ROWS:
        _fail('INVALID_WORK_LIST', ['A work list can contain at most 100 rows'])
    if not rows:
        _fail('INVALID_WORK_LIST', ['Work list is empty'])
    parsed, errors = [], []
    for index, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            errors.append(f'row {index}: row must be an object')
            continue
        if set(row) - {'account', 'expected', 'reference', 'note'}:
            errors.append(f'row {index}: unsupported column')
            continue
        item, error = normalize_row(row.get('account'), row.get('expected'), row.get('reference', ''), row.get('note', ''), index)
        if error:
            errors.append(error)
        else:
            parsed.append(item)
    if errors:
        _fail('INVALID_WORK_LIST', errors)
    _reject_duplicates(parsed)
    return parsed


def parse_text(text):
    if not isinstance(text, str):
        _fail('INVALID_WORK_LIST', ['Work list text must be a string'])
    if len(text) > MAX_TEXT:
        _fail('INVALID_WORK_LIST', ['Work list text must be at most 256 KB'])
    first = next((line for line in text.splitlines() if line.strip()), '')
    delimiter = '\t' if '\t' in first else ','
    header = None
    parsed, errors, data_rows = [], [], 0
    for line_no, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        try:
            cells = [cell.strip() for cell in next(csv.reader([line], delimiter=delimiter))]
        except csv.Error:
            errors.append(f'row {line_no}: row could not be read')
            continue
        if header is None and cells and cells[0].lower() == 'account' and 'expected' in {cell.lower() for cell in cells}:
            names = [cell.lower() for cell in cells]
            allowed = {'account', 'expected', 'reference', 'note'}
            if 'expected' not in names or any(name not in allowed for name in names) or len(names) != len(set(names)):
                _fail('INVALID_WORK_LIST', ['header must be account, expected, and optional reference and note'])
            header = names
            continue
        data_rows += 1
        if data_rows > MAX_ROWS:
            _fail('INVALID_WORK_LIST', ['A work list can contain at most 100 rows'])
        if header:
            if len(cells) != len(header):
                errors.append(f'row {line_no}: column count does not match the header')
                continue
            mapped = {header[i]: cells[i] for i in range(len(header))}
        else:
            if len(cells) < 2 or len(cells) > 4:
                errors.append(f'row {line_no}: use account, expected, and optional reference and note')
                continue
            names = ('account', 'expected', 'reference', 'note')[:len(cells)]
            mapped = {names[i]: cells[i] for i in range(len(cells))}
        item, error = normalize_row(mapped.get('account', ''), mapped.get('expected', ''), mapped.get('reference', ''), mapped.get('note', ''), line_no)
        if error:
            errors.append(error)
        else:
            parsed.append(item)
    if errors:
        _fail('INVALID_WORK_LIST', errors)
    if not parsed:
        _fail('INVALID_WORK_LIST', ['Work list is empty'])
    _reject_duplicates(parsed)
    return parsed


def parse_input(data):
    if not isinstance(data, dict):
        _fail('INVALID_WORK_LIST', ['Request must be a JSON object'])
    if set(data) == {'text'}:
        return parse_text(data.get('text'))
    if set(data) == {'rows'}:
        return parse_rows(data.get('rows'))
    _fail('INVALID_WORK_LIST', ['Send a text work list or a rows list'])


def _safe_token(value, prefix):
    if value and value not in BANNED and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:#-]{0,119}', value):
        return value
    return prefix + hashlib.sha256((value or '').encode('utf-8')).hexdigest()[:20]


def snapshot_bytes(items, stamp):
    batch_id = 'audit-' + hashlib.sha256((stamp + '\n' + '\n'.join(item['logical_key'] for item in items)).encode('utf-8')).hexdigest()[:32]
    work_items = []
    for item in items:
        notes = []
        if item['reference']:
            notes.append({'text': 'Reference: ' + item['reference'], 'source_id': SOURCE_ID})
        if item['note']:
            notes.append({'text': 'Note: ' + item['note'], 'source_id': SOURCE_ID})
        work_items.append({
            'work_item_id': item['work_item_id'],
            'work_order_id': _safe_token(item['reference'], 'ref-'),
            'type': 'service-change',
            'title': item['display'][:500],
            'customer': {'display_name': 'Account ' + item['account'], 'account_number': item['account']},
            'service': {'service_id': item['account'], 'address': None},
            'requested_at': stamp,
            'completed_at': None,
            'notes': notes,
            'checks': [{
                'check_id': item['check_id'], 'attribute': item['attribute'], 'label': item['label'],
                'action': 'CHANGE', 'expected': item['expected'], 'display_expected': item['display'], 'required': True,
            }],
            'actual': [],
        })
    doc = {
        'schema_version': 'REPLICANT SNAPSHOT v1', 'batch_id': batch_id, 'label': 'Service change audit',
        'source_label': 'Operator work list', 'as_of': stamp, 'writes': False,
        'sources': [{'source_id': SOURCE_ID, 'label': 'Operator work list', 'kind': 'operator_work_list',
                     'as_of': None, 'available': False, 'writes': False}],
        'work_items': work_items,
    }
    return batch_id, json.dumps(doc, ensure_ascii=False).encode('utf-8')


def _existing(store, items):
    found = []
    with store.connection() as conn:
        for item in items:
            row = conn.execute('SELECT batch_id, item_id FROM audit_items WHERE logical_key=?', (item['logical_key'],)).fetchone()
            if row:
                found.append({'batch_id': row['batch_id'], 'work_item_id': row['item_id']})
    return found


def _insert_items(store, batch_id, items, stamp):
    with store.connection() as conn:
        for item in items:
            conn.execute('''INSERT INTO audit_items(batch_id,item_id,logical_key,state,decision,reason,observed_identity,
                observed_facts,evidence_at,attempt_count,reviewed,note,certainty,expected_text,updated_at)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                         (batch_id, item['work_item_id'], item['logical_key'], 'QUEUED', None, '', '', '{}', None, 0, 0,
                          item['note'], '', item['display'], stamp))
        store.event(conn, 'AUDIT_IMPORTED', batch_id, metadata={'item_count': len(items)})


def import_work_list(store, data, request=None):
    items = parse_input(data)
    existing = _existing(store, items)
    if existing:
        raise HTTPException(409, {'code': 'DUPLICATE_WORK_ITEM', 'existing': existing,
                                  'message': 'This work item is already in a batch. It was not imported again.'})
    stamp = now()
    batch_id, raw = snapshot_bytes(items, stamp)
    store.import_batch(raw, request)
    _insert_items(store, batch_id, items, stamp)
    return {'batch_id': batch_id, 'imported': len(items), 'writes': False, 'audit': present(store, batch_id)}


def _clean_orders(raw):
    if not isinstance(raw, list):
        return None
    rows = []
    for row in raw[:100]:
        if not isinstance(row, dict):
            continue
        work_type = row.get('work_type')
        status = row.get('status')
        if not isinstance(work_type, str) or not isinstance(status, str):
            continue
        if not _control_free(work_type) or not _control_free(status):
            continue
        work_type = _collapse(work_type)
        status = _collapse(status)
        if not work_type or len(work_type) > 120 or len(status) > 120:
            continue
        rows.append({'work_type': work_type, 'status': status})
    return rows


def _clean_facts(raw):
    if not isinstance(raw, dict):
        return {}
    facts = {}
    if raw.get('autopay') in {'ON', 'OFF', 'UNKNOWN'}:
        facts['autopay'] = raw['autopay']
    if raw.get('recovery') in {'ARRANGED', 'COMPLETED', 'NOT_ARRANGED', 'UNKNOWN'}:
        facts['recovery'] = raw['recovery']
    if 'work_orders' in raw:
        orders = _clean_orders(raw.get('work_orders'))
        if orders is not None:
            facts['work_orders'] = orders
    raw_orders = raw.get('work_orders')
    if raw.get('work_orders_truncated') is True or (isinstance(raw_orders, list) and len(raw_orders) > 100):
        facts['work_orders_truncated'] = True
    if raw.get('work_orders_more_pages') is True:
        facts['work_orders_more_pages'] = True
    chosen = raw.get('work_order')
    if isinstance(chosen, dict):
        safe = _clean_orders([chosen])
        if safe and _concrete_status(safe[0]['status']):
            facts['work_order'] = safe[0]
    return facts


def _sentence(check, observed):
    attr = check.get('attribute')
    expected = str(check.get('expected') or '').strip().lower().replace('_', ' ')
    if attr == 'autopay':
        left, right = 'autopay ' + expected, 'autopay ' + str(observed)
    elif attr == 'recovery':
        left, right = 'recovery ' + expected, 'recovery ' + str(observed).replace('_', ' ')
    else:
        left = check.get('display_expected') or expected
        right = str(observed)
    return f'Expected {left}; current account shows {right}.'


def _compare(check, facts):
    mapping = EXPECTED_FACT.get(check.get('attribute'))
    if mapping is None:
        return 'unknown', None
    token = str(check.get('expected') or '').strip().lower().replace(' ', '_').replace('-', '_')
    want = mapping.get(token)
    observed = facts.get(check.get('attribute'))
    if want is None or observed in (None, 'UNKNOWN'):
        return 'unknown', None
    if observed == want:
        return 'match', observed
    if observed in mapping.values():
        return 'conflict', observed
    return 'unknown', None


def _judge_work_order(check, facts):
    """One exact visible work type. Dates, ids, and page position do not choose a row."""
    raw = str(check.get('expected') or '')
    parts = raw.split('\n', 1)
    if len(parts) != 2 or not _collapse(parts[0]) or not _concrete_status(parts[1]):
        return 'NEEDS_REVIEW', NOT_ESTABLISHED, 'MISSING INFORMATION'
    want_type, want_status = _collapse(parts[0]), _collapse(parts[1])
    rows = facts.get('work_orders') if isinstance(facts, dict) else None
    if not isinstance(rows, list):
        return 'NEEDS_REVIEW', WORK_ORDER_ZERO, 'MISSING INFORMATION'
    matches = [row for row in rows if _same_label(row.get('work_type', ''), want_type)]
    if len(matches) > 1:
        return 'NEEDS_REVIEW', WORK_ORDER_AMBIGUOUS, 'MISSING INFORMATION'
    if facts.get('work_orders_truncated') is True:
        return 'NEEDS_REVIEW', WORK_ORDER_TRUNCATED, 'MISSING INFORMATION'
    if facts.get('work_orders_more_pages') is True:
        return 'NEEDS_REVIEW', WORK_ORDER_MORE_PAGES, 'MISSING INFORMATION'
    if not matches:
        return 'NEEDS_REVIEW', WORK_ORDER_ZERO, 'MISSING INFORMATION'
    observed_type = matches[0]['work_type']
    observed_status = matches[0]['status']
    if not _concrete_status(observed_status):
        return 'NEEDS_REVIEW', WORK_ORDER_STATUS, 'MISSING INFORMATION'
    line = f'Expected: {want_type} — {want_status}\nObserved: {observed_type} — {observed_status}'
    facts['work_order'] = {'work_type': observed_type, 'status': observed_status}
    if _same_label(observed_status, want_status):
        return 'VERIFIED', line + CAVEAT, 'CONFIRMED BY RULES'
    return 'MISMATCH', line + CAVEAT, 'CONFIRMED BY RULES'


def _judge(checks, facts):
    required = [check for check in checks if check.get('required') is True]
    if len(required) == 1 and required[0].get('attribute') == 'work_order_status':
        return _judge_work_order(required[0], facts)
    compared = [(kind, check, value) for check in required for kind, value in [_compare(check, facts)]]
    conflicts = [item for item in compared if item[0] == 'conflict']
    unknowns = [item for item in compared if item[0] == 'unknown']
    matches = [item for item in compared if item[0] == 'match']
    if conflicts:
        parts = [_sentence(check, value) for _, check, value in conflicts]
        if unknowns:
            parts.append('Another requested check is not established by the available observations.')
        return 'MISMATCH', ' '.join(parts) + CAVEAT, 'CONFIRMED BY RULES'
    if unknowns or not matches:
        return 'NEEDS_REVIEW', NOT_ESTABLISHED, 'MISSING INFORMATION'
    return 'VERIFIED', ' '.join(_sentence(check, value) for _, check, value in matches) + CAVEAT, 'CONFIRMED BY RULES'


def _pack(decision, reason, certainty, identity, facts, evidence_at):
    return {'decision': decision, 'reason': reason, 'certainty': certainty, 'observed_identity': identity,
            'observed_facts': facts, 'evidence_at': evidence_at}


def _unavailable(code, evidence_at, identity=''):
    return _pack('READ_UNAVAILABLE', UNAVAILABLE_TEXT[code], '', identity, {}, evidence_at)


def _review(code, evidence_at):
    return _pack('NEEDS_REVIEW', REVIEW_TEXT[code], 'MISSING INFORMATION', code, {}, evidence_at)


def _observed_time(observation, fallback):
    stamped = observation.get('observed_at') if isinstance(observation, dict) else None
    if isinstance(stamped, str):
        try:
            date(stamped)
            return stamped
        except ValueError:
            return fallback
    return fallback


def classify_observation(checks, observation, evidence_at):
    """Classify one read. Unknown is not a mismatch, and a missed read is not a failed change."""
    if not isinstance(observation, dict):
        return _unavailable('INVALID_RESULT', evidence_at)
    kind = observation.get('_kind')
    state = observation.get('state')
    reason = observation.get('reason')
    identity = observation.get('identity')
    if kind == 'TIMEOUT' or reason == 'TIMEOUT':
        return _unavailable('TIMEOUT', evidence_at)
    if identity in IDENTITY_REVIEW or reason in IDENTITY_REVIEW or state in IDENTITY_REVIEW:
        code = identity if identity in IDENTITY_REVIEW else reason if reason in IDENTITY_REVIEW else state
        return _review(code, evidence_at)
    if state == 'TAB_NOT_CONNECTED' or reason == 'TAB_NOT_CONNECTED':
        return _unavailable('TAB_NOT_CONNECTED', evidence_at)
    if state == 'BRIDGE_UNAVAILABLE' or reason in {'BRIDGE_UNAVAILABLE', 'PRIVATE_SEAM_UNAVAILABLE'}:
        return _unavailable('BRIDGE_UNAVAILABLE', evidence_at)
    if state == 'BINDING_STALE' or reason == 'STALE':
        return _unavailable('BINDING_STALE', evidence_at, 'STALE')
    if state == 'UNBOUND' or reason in {'EXPLICIT_BINDING_REQUIRED', 'REVOKED'}:
        return _unavailable('EXPLICIT_BINDING_REQUIRED', evidence_at, 'UNBOUND')
    confirmed = identity == 'CONFIRMED' or (state in {'READ_AVAILABLE', 'READ_DEGRADED'} and reason in CONFIRMED_REASONS)
    if not confirmed:
        return _unavailable('INVALID_RESULT', evidence_at)
    facts = _clean_facts(observation.get('facts'))
    decision, text, certainty = _judge(checks, facts)
    return _pack(decision, text, certainty, 'CONFIRMED', facts, _observed_time(observation, evidence_at))


def _apply_hook(item, outcome):
    safe = {'observed_identity': outcome['observed_identity'], 'facts': dict(outcome['observed_facts']), 'state': outcome['decision']}
    try:
        hooked = analyze(item, safe, outcome['decision'], outcome['reason'], outcome['certainty'])
    except Exception:
        return outcome
    if not (isinstance(hooked, tuple) and len(hooked) == 3 and hooked[0] == outcome['decision'] and hooked[2] in CERTAINTY):
        return outcome
    if not isinstance(hooked[1], str) or len(hooked[1]) > 1000 or not _control_free(hooked[1]):
        return outcome
    outcome['reason'] = hooked[1]
    outcome['certainty'] = hooked[2]
    return outcome


def _read_provider(provider, loaded, item_id):
    try:
        result = provider.read(loaded, item_id)
    except TimeoutError:
        return {'_kind': 'TIMEOUT'}
    except Exception:
        return {'_kind': 'INVALID_RESULT'}
    if not isinstance(result, dict):
        return {'_kind': 'INVALID_RESULT'}
    return result


def _load(store, batch_id):
    with store.connection() as conn:
        return store.batch(conn, batch_id)


def _begin(store, batch_id, item_id):
    stamped = now()
    with store.connection() as conn:
        cur = conn.execute('''UPDATE audit_items SET state='READING', attempt_count=attempt_count+1, updated_at=?
            WHERE batch_id=? AND item_id=? AND state='QUEUED' ''', (stamped, batch_id, item_id))
        if cur.rowcount != 1:
            return False
        conn.execute('''INSERT INTO audit_attempts(batch_id,item_id,started_at,finished_at,phase,outcome,reason,observation)
            VALUES(?,?,?,?,?,?,?,?)''', (batch_id, item_id, stamped, None, 'READING', None, '', '{}'))
        return True


def _mark_checking(store, batch_id, item_id):
    stamped = now()
    with store.connection() as conn:
        cur = conn.execute('''UPDATE audit_items SET state='CHECKING', updated_at=?
            WHERE batch_id=? AND item_id=? AND state='READING' ''', (stamped, batch_id, item_id))
        if cur.rowcount != 1:
            return False
        conn.execute('''UPDATE audit_attempts SET phase='CHECKING' WHERE batch_id=? AND item_id=? AND finished_at IS NULL''',
                     (batch_id, item_id))
        return True


def _finish(store, batch_id, item_id, outcome):
    stamped = outcome['evidence_at'] or now()
    facts = json.dumps(outcome['observed_facts'], sort_keys=True, separators=(',', ':'))
    observation = json.dumps({'facts': outcome['observed_facts'], 'observed_identity': outcome['observed_identity'],
                              'state': outcome['decision']}, sort_keys=True, separators=(',', ':'))
    with store.connection() as conn:
        cur = conn.execute('''UPDATE audit_items SET state=?, decision=?, reason=?, observed_identity=?, observed_facts=?,
            evidence_at=?, certainty=?, updated_at=? WHERE batch_id=? AND item_id=? AND state='CHECKING' ''',
                           (outcome['decision'], outcome['decision'], outcome['reason'], outcome['observed_identity'],
                            facts, stamped, outcome['certainty'], stamped, batch_id, item_id))
        if cur.rowcount != 1:
            return False
        conn.execute('''UPDATE audit_attempts SET finished_at=?, phase='CHECKING', outcome=?, reason=?, observation=?
            WHERE batch_id=? AND item_id=? AND finished_at IS NULL''',
                     (stamped, outcome['decision'], outcome['reason'], observation, batch_id, item_id))
        store.event(conn, 'AUDIT_ATTEMPT_FINISHED', batch_id, item_id, {'state': outcome['decision']})
        return True


def _force_unavailable(store, batch_id, item_id):
    outcome = _unavailable('INVALID_RESULT', now())
    with store.connection() as conn:
        row = conn.execute('SELECT state FROM audit_items WHERE batch_id=? AND item_id=?', (batch_id, item_id)).fetchone()
        if not row or row['state'] not in {'QUEUED', 'READING', 'CHECKING'}:
            return
        if row['state'] == 'QUEUED':
            conn.execute('''UPDATE audit_items SET state='READING', attempt_count=attempt_count+1, updated_at=?
                WHERE batch_id=? AND item_id=? AND state='QUEUED' ''', (outcome['evidence_at'], batch_id, item_id))
            conn.execute('''INSERT INTO audit_attempts(batch_id,item_id,started_at,finished_at,phase,outcome,reason,observation)
                VALUES(?,?,?,?,?,?,?,?)''', (batch_id, item_id, outcome['evidence_at'], None, 'READING', None, '', '{}'))
        conn.execute('''UPDATE audit_items SET state='CHECKING', updated_at=? WHERE batch_id=? AND item_id=? AND state='READING' ''',
                     (outcome['evidence_at'], batch_id, item_id))
    _finish(store, batch_id, item_id, outcome)


def process_item(store, provider, batch_id, item_id):
    if not _begin(store, batch_id, item_id):
        return False
    loaded = _load(store, batch_id)
    raw = _read_provider(provider, loaded, item_id)
    if not _mark_checking(store, batch_id, item_id):
        return False
    item = next((entry for entry in loaded['snapshot']['work_items'] if entry['work_item_id'] == item_id), {'checks': []})
    try:
        outcome = _apply_hook(item, classify_observation(item.get('checks') or [], raw, now()))
    except HTTPException:
        raise
    except Exception:
        outcome = _unavailable('INVALID_RESULT', now())
    return _finish(store, batch_id, item_id, outcome)


def reconcile(conn, store, batch_id):
    stamped = now()
    reason = UNAVAILABLE_TEXT['ATTEMPT_INTERRUPTED']
    rows = conn.execute("SELECT item_id FROM audit_items WHERE batch_id=? AND state IN ('READING','CHECKING')", (batch_id,)).fetchall()
    for row in rows:
        item_id = row['item_id']
        conn.execute('''UPDATE audit_items SET state='READ_UNAVAILABLE', decision='READ_UNAVAILABLE', reason=?,
            observed_identity='', observed_facts='{}', evidence_at=?, certainty='', updated_at=?
            WHERE batch_id=? AND item_id=? AND state IN ('READING','CHECKING')''',
                     (reason, stamped, stamped, batch_id, item_id))
        closed = conn.execute('''UPDATE audit_attempts SET finished_at=?, outcome='READ_UNAVAILABLE', reason=?
            WHERE batch_id=? AND item_id=? AND finished_at IS NULL''', (stamped, reason, batch_id, item_id)).rowcount
        if closed == 0:
            conn.execute('''INSERT INTO audit_attempts(batch_id,item_id,started_at,finished_at,phase,outcome,reason,observation)
                VALUES(?,?,?,?,?,?,?,?)''', (batch_id, item_id, stamped, stamped, 'READING', 'READ_UNAVAILABLE', reason, '{}'))
        store.event(conn, 'AUDIT_ATTEMPT_FINISHED', batch_id, item_id, {'state': 'READ_UNAVAILABLE'})


def _require_item(conn, batch_id, item_id):
    row = conn.execute('SELECT * FROM audit_items WHERE batch_id=? AND item_id=?', (batch_id, item_id)).fetchone()
    if row is None:
        if conn.execute('SELECT 1 FROM batches WHERE batch_id=?', (batch_id,)).fetchone() is None:
            raise HTTPException(404, 'Batch not found')
        raise HTTPException(404, 'Work item not found')
    return row


def _public_attempt(row):
    try:
        observed = json.loads(row['observation'])
    except (TypeError, ValueError):
        observed = {}
    facts = _clean_facts(observed.get('facts')) if isinstance(observed, dict) else {}
    return {'started_at': row['started_at'], 'finished_at': row['finished_at'], 'phase': row['phase'],
            'outcome': row['outcome'], 'reason': row['reason'], 'observed_facts': facts}


def present(store, batch_id):
    with store.connection() as conn:
        loaded = store.batch(conn, batch_id)
        reconcile(conn, store, batch_id)
        rows = conn.execute('SELECT * FROM audit_items WHERE batch_id=? ORDER BY rowid', (batch_id,)).fetchall()
        if not rows:
            raise HTTPException(404, 'Audit batch not found')
        attempts = {}
        for attempt in conn.execute('SELECT * FROM audit_attempts WHERE batch_id=? ORDER BY attempt_id', (batch_id,)):
            attempts.setdefault(attempt['item_id'], []).append(_public_attempt(attempt))
        by_id = {item['work_item_id']: item for item in loaded['snapshot']['work_items']}
        counts = {'total': len(rows), 'queued': 0, 'reading': 0, 'checking': 0, 'verified': 0, 'mismatch': 0,
                  'needs_review': 0, 'read_unavailable': 0, 'reviewed': 0}
        names = {'QUEUED': 'queued', 'READING': 'reading', 'CHECKING': 'checking', 'VERIFIED': 'verified',
                 'MISMATCH': 'mismatch', 'NEEDS_REVIEW': 'needs_review', 'READ_UNAVAILABLE': 'read_unavailable'}
        items = []
        for row in rows:
            key = names.get(row['state'])
            if key:
                counts[key] += 1
            if row['reviewed']:
                counts['reviewed'] += 1
            source = by_id.get(row['item_id'], {})
            reference = ''
            for note in source.get('notes') or []:
                if str(note.get('text', '')).startswith('Reference: '):
                    reference = note['text'][len('Reference: '):]
            customer = source.get('customer') or {}
            try:
                facts = _clean_facts(json.loads(row['observed_facts']))
            except (TypeError, ValueError):
                facts = {}
            history = attempts.get(row['item_id'], [])[-20:]
            items.append({
                'work_item_id': row['item_id'],
                'account': customer.get('account_number', ''),
                'display_name': customer.get('display_name', ''),
                'expected_change': row['expected_text'],
                'reference': reference,
                'observed_facts': facts,
                'observed_state': facts,
                'decision': row['decision'],
                'reason': row['reason'],
                'evidence_at': row['evidence_at'],
                'attempt_count': row['attempt_count'],
                'last_attempt': history[-1] if history else None,
                'attempts': history,
                'reviewed': bool(row['reviewed']),
                'note': row['note'],
                'state': row['state'],
                'observed_identity': row['observed_identity'],
                'certainty': row['certainty'],
                'updated_at': row['updated_at'],
            })
    return {'batch_id': batch_id, 'writes': False, 'imported_at': loaded['metadata']['imported_at'],
            'label': loaded['snapshot'].get('label', ''), 'progress': counts, 'remaining_queued': counts['queued'],
            'items': items}


def run_queued(store, provider, batch_id, only_item=None):
    with store.connection() as conn:
        # Touch the batch first so a missing batch stays 404 before any job write.
        store.batch(conn, batch_id)
        reconcile(conn, store, batch_id)
        if only_item is None:
            selected = conn.execute("SELECT item_id FROM audit_items WHERE batch_id=? AND state='QUEUED' ORDER BY rowid LIMIT ?",
                                    (batch_id, RUN_LIMIT)).fetchall()
            ids = [row['item_id'] for row in selected]
        else:
            ids = [only_item]
    for item_id in ids:
        try:
            process_item(store, provider, batch_id, item_id)
        except HTTPException:
            raise
        except Exception:
            _force_unavailable(store, batch_id, item_id)
    return present(store, batch_id)


def retry_item(store, provider, batch_id, item_id):
    with store.connection() as conn:
        store.batch(conn, batch_id)
        reconcile(conn, store, batch_id)
    with store.connection() as conn:
        row = _require_item(conn, batch_id, item_id)
        if row['state'] != 'READ_UNAVAILABLE':
            raise HTTPException(409, {'code': 'RETRY_NOT_AVAILABLE', 'message': 'Retry is only available when the read did not complete.'})
        conn.execute('''UPDATE audit_items SET state='QUEUED', decision=NULL, reason='', certainty='', updated_at=?
            WHERE batch_id=? AND item_id=? AND state='READ_UNAVAILABLE' ''', (now(), batch_id, item_id))
    process_item(store, provider, batch_id, item_id)
    return present(store, batch_id)


def mark_reviewed(store, batch_id, item_id):
    with store.connection() as conn:
        _require_item(conn, batch_id, item_id)
        conn.execute('UPDATE audit_items SET reviewed=1, updated_at=? WHERE batch_id=? AND item_id=?', (now(), batch_id, item_id))
    return present(store, batch_id)


def save_note(store, batch_id, item_id, note):
    if not _control_free(note):
        _fail('INVALID_NOTE', ['note must be nonblank text of at most 1000 characters'])
    text = _collapse(note)
    if not text or len(text) > 1000:
        _fail('INVALID_NOTE', ['note must be nonblank text of at most 1000 characters'])
    with store.connection() as conn:
        _require_item(conn, batch_id, item_id)
        conn.execute('UPDATE audit_items SET note=?, updated_at=? WHERE batch_id=? AND item_id=?', (text, now(), batch_id, item_id))
    return present(store, batch_id)


async def _read_json(request, limit):
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > limit:
            raise HTTPException(413, 'Request too large')
    if not raw:
        return {}
    try:
        data = json.loads(bytes(raw).decode('utf-8'), object_pairs_hook=pairs,
                          parse_constant=lambda _: (_ for _ in ()).throw(ValueError('nonfinite')))
    except Exception:
        _fail('INVALID_WORK_LIST', ['Request is not valid JSON'])
    if not isinstance(data, dict):
        _fail('INVALID_WORK_LIST', ['Request must be a JSON object'])
    return data


class SeamReadProvider:
    """Uses the accepted private read path when a binding is already BOUND."""

    def __init__(self, seam):
        self.seam = seam

    def read(self, loaded, item_id):
        status = self.seam.call('status', loaded, item_id)
        if not isinstance(status, dict) or status.get('state') != 'BOUND':
            if isinstance(status, dict):
                return status
            return {'state': 'BRIDGE_UNAVAILABLE', 'reason': 'PRIVATE_SEAM_UNAVAILABLE'}
        return self.seam.call('read', loaded, item_id)


def install_routes(router, store, provider):
    def owned(request, batch_id):
        with store.connection() as conn:
            refuse_remote_r3(request, conn, batch_id)

    @router.post('/audits/import')
    async def import_audit(request: Request):
        return import_work_list(store, await _read_json(request, 300 * 1024), request)

    @router.get('/batches/{batch_id}/audit')
    def get_audit(batch_id: str, request: Request):
        owned(request, batch_id)
        return present(store, batch_id)

    @router.post('/batches/{batch_id}/audit/run')
    async def run_audit(batch_id: str, request: Request):
        owned(request, batch_id)
        if await _read_json(request, 1024) != {}:
            _fail('INVALID_RUN', ['run does not take options'])
        return run_queued(store, provider, batch_id)

    @router.post('/batches/{batch_id}/items/{item_id}/audit/retry')
    async def retry_audit(batch_id: str, item_id: str, request: Request):
        owned(request, batch_id)
        if await _read_json(request, 1024) != {}:
            _fail('INVALID_RUN', ['retry does not take options'])
        return retry_item(store, provider, batch_id, item_id)

    @router.post('/batches/{batch_id}/items/{item_id}/audit/review')
    async def review_audit(batch_id: str, item_id: str, request: Request):
        owned(request, batch_id)
        data = await _read_json(request, 1024)
        if set(data) != {'reviewed'} or data.get('reviewed') is not True:
            _fail('INVALID_REVIEW', ['reviewed must be true'])
        return mark_reviewed(store, batch_id, item_id)

    @router.post('/batches/{batch_id}/items/{item_id}/audit/note')
    async def note_audit(batch_id: str, item_id: str, request: Request):
        owned(request, batch_id)
        data = await _read_json(request, 4096)
        if set(data) != {'note'}:
            _fail('INVALID_NOTE', ['note must be nonblank text of at most 1000 characters'])
        return save_note(store, batch_id, item_id, data.get('note'))
