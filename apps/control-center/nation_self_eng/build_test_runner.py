"""Fixed test IDs and offline pytest process; never executes model commands.

Run this host process in an OS-restricted workspace. Python network guards are
test hygiene, not an OS security boundary for arbitrary generated programs.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class TestSpec:
    test_id: str
    path: str
    kind: str = 'acceptance'


BOOTSTRAP = r'''
import json, os, socket, sys, tempfile
from pathlib import Path
source, target, scratch = map(Path, sys.argv[1:4])
scratch.mkdir(parents=True, exist_ok=True)
tempfile.tempdir = str(scratch)
for key in ('TMP', 'TEMP', 'LOCALAPPDATA'):
    os.environ[key] = str(scratch)
os.environ['NATION_DOCTOR_REINS_TOKEN_FILE'] = str(scratch/'absent-token')
os.environ['AI_NATION_DOCTOR_RA1_KEY_FILE'] = str(scratch/'absent-key')
os.environ['PYTEST_DISABLE_PLUGIN_AUTOLOAD'] = '1'
sys.dont_write_bytecode = True
sys.path[:0] = [str(source/'control-center'), str(source)]
def offline(*a, **k):
    raise RuntimeError('OFFLINE_TEST_NO_NETWORK')
socket.socket.connect = offline
socket.socket.connect_ex = offline
socket.create_connection = offline
import pytest
raise SystemExit(pytest.main(['-q', '-r', 'a', '-p', 'no:cacheprovider',
    '--import-mode=importlib', '--basetemp', str(scratch/'pytest'),
    '--junitxml', str(scratch/'results.xml'), str(target)]))
'''


class OfflinePytestRunner:
    def __init__(self, *, python=None, dependency_path=None, timeout_seconds=90):
        if not 1 <= timeout_seconds <= 300:
            raise ValueError('invalid_test_deadline')
        self.python = python or sys.executable
        self.dependency_path = dependency_path
        self.timeout_seconds = timeout_seconds

    def run(self, source, specs, scratch):
        source, scratch = Path(source), Path(scratch)
        results = []
        for index, spec in enumerate(specs):
            started = time.monotonic()
            env = dict(os.environ)
            env['PYTHONDONTWRITEBYTECODE'] = '1'
            if self.dependency_path:
                env['PYTHONPATH'] = str(self.dependency_path)
            argv = [self.python, '-B', '-c', BOOTSTRAP, str(source),
                    str(source / spec.path), str(scratch / ('test-' + str(index)))]
            try:
                p = subprocess.run(argv, cwd=source, env=env, capture_output=True,
                    text=True, encoding='utf-8', errors='replace', timeout=self.timeout_seconds)
                code, output = p.returncode, p.stdout + p.stderr
            except subprocess.TimeoutExpired as exc:
                code, output = 124, 'TEST_TIMEOUT\n' + str(exc.stdout or '') + str(exc.stderr or '')
            counts = dict(tests=0, failures=0, errors=0, skipped=0)
            xml_path = scratch / ('test-' + str(index)) / 'results.xml'
            if xml_path.is_file():
                try:
                    for suite in ET.parse(xml_path).iter('testsuite'):
                        for key in counts:
                            counts[key] += int(suite.get(key, '0'))
                except (ET.ParseError, ValueError):
                    counts['errors'] += 1
            passed_count = counts['tests'] - counts['failures'] - counts['errors'] - counts['skipped']
            results.append({'test_id': spec.test_id, 'path': spec.path, 'kind': spec.kind,
                'passed': code == 0 and passed_count > 0 and counts['failures'] == counts['errors'] == 0,
                'passed_count': max(0, passed_count), 'failed_count': counts['failures'] + counts['errors'],
                'skipped_count': counts['skipped'], 'exit_code': code, 'output': output,
                'elapsed_seconds': round(time.monotonic()-started, 3)})
        return results
