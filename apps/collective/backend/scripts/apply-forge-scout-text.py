"""Apply the Forge / Scout identities line by line, inside each agent's own block.

Earlier attempt replaced global strings, so the second agent inherited the first agent's role. This
walks the file, tracks which agent block it is in, and changes only that block's four fields. The
file's formatting is untouched.

    python scripts/apply-forge-scout-text.py <tree> [<tree> ...]
"""
import io
import json
import os
import re
import shutil
import sys

SOURCE = 'operator-approved 2026-11-27 (HANDOFFS/FORGE-SCOUT-IDENTITY-FOR-FREEBUFF-20261127.md)'

IDENTITIES = {
    'msi': {
        'name': 'Forge',
        'glyph': 'FO',
        'role': 'Forge \u2014 rapid development, building and execution (MSI GP66).',
        'identitySource': SOURCE,
    },
    'asus': {
        'name': 'Scout',
        'glyph': 'SC',
        'role': 'Scout \u2014 exploration, investigation and testing (ASUS TUF 15).',
        'identitySource': SOURCE,
    },
}

ID_LINE = re.compile(r'^\s*"id":\s*"([a-z0-9_-]+)"')
FIELD_LINE = re.compile(r'^(\s*)"(name|glyph|role|identitySource)":\s*"(.*)",\s*$')
# An agent's own fields sit at six spaces; a nested model/host entry sits deeper. Only the agent's
# fields are identity, so the indent decides — a model called "msi-qwen3.5-4b" is not the agent Forge.
AGENT_INDENT = ' ' * 6

for tree in sys.argv[1:]:
    path = os.path.join(tree, 'config.json')
    backup = os.path.join(tree, 'config.json.pre-forge-scout-20261127')
    if os.path.exists(backup):
        shutil.copyfile(backup, path)
    with io.open(path, encoding='utf-8', newline='') as f:
        text = f.read()

    lines = text.split('\n')
    current = None
    changed = 0
    for index, line in enumerate(lines):
        match = ID_LINE.match(line)
        if match:
            current = match.group(1) if match.group(1) in IDENTITIES else None
            continue
        field = FIELD_LINE.match(line)
        if not field or current is None:
            continue
        indent, key, _old = field.groups()
        if indent != AGENT_INDENT:
            continue
        value = IDENTITIES[current][key]
        lines[index] = '%s"%s": %s,' % (indent, key, json.dumps(value, ensure_ascii=False))
        changed += 1

    rendered = '\n'.join(lines)
    with io.open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(rendered)
    config = json.loads(rendered)
    rows = [
        (a['id'], a.get('name'), a.get('glyph'), a.get('role'), a.get('role'))
        for a in config.get('agents', [])
        if a.get('id') in IDENTITIES
    ]
    print(f'{os.path.basename(tree)}: {changed} fields changed, valid JSON')
    for agent_id, name, glyph, role, _ in rows:
        print(f'  {agent_id}: {name} ({glyph}) — {role}')
