import argparse
import concurrent.futures
import datetime
import hashlib
import http.client
import json
import os
import platform
import queue
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs

VERSION = 'Desktop R1 / 0.4.0'
APP = 'Network Nation'
HERE = os.path.dirname(os.path.abspath(__file__))
UI_FILE = os.path.join(HERE, 'network_nation_ui.html')
RUNS_DIR = os.path.join(HERE, 'runs')

_PATTERN = bytes(range(256)) * 4096  # 1 MiB deterministic tile, repeated
_IS_WIN = sys.platform.startswith('win')
_NO_WINDOW = 0x08000000 if _IS_WIN else 0


def human(n):
    for unit in ('B', 'KiB', 'MiB', 'GiB'):
        if n < 1024 or unit == 'GiB':
            return f'{n:.2f} {unit}'
        n /= 1024


def mbps(nbytes, seconds):
    return nbytes * 8 / seconds / 1e6 if seconds > 0 else 0.0


def payload_slice(start, end):
    """Repeatable offset-aware data: 1 MiB deterministic sequence, tiled."""
    pattern = _PATTERN
    left = end - start
    offset = start % len(pattern)
    while left:
        size = min(left, len(pattern) - offset)
        yield memoryview(pattern)[offset:offset + size]
        left -= size
        offset = 0


def is_ipv4(text):
    return bool(re.fullmatch(r'\d{1,3}(\.\d{1,3}){3}', text or '')) and _inet_aton_ok(text)


def _inet_aton_ok(text):
    try:
        socket.inet_aton(text)
        return True
    except OSError:
        return False


def now_iso():
    return datetime.datetime.now().astimezone().isoformat(timespec='seconds')


# --------------------------------------------------------------------------
# Terminal style (AI Nation palette; off for pipes and NO_COLOR)
# --------------------------------------------------------------------------

def _enable_windows_vt():
    try:
        import ctypes
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.GetStdHandle(-11)
        mode = ctypes.c_uint32()
        if not kernel32.GetConsoleMode(handle, ctypes.byref(mode)):
            return False
        return bool(kernel32.SetConsoleMode(handle, mode.value | 0x0004))
    except Exception:
        return False


class Style:
    PALETTE = {
        'cyan': '38;2;56;200;240',
        'sage': '38;2;140;190;150',
        'coral': '38;2;240;130;112',
        'amber': '38;2;226;178;82',
        'violet': '38;2;180;140;242',
        'bone': '38;2;214;206;184',
        'steel': '38;2;111;135;166',
        'ink': '38;2;233;237;241',
        'dim': '38;2;128;137;148',
        'bold': '1',
    }

    def __init__(self, stream=None):
        stream = stream or sys.stdout
        on = hasattr(stream, 'isatty') and stream.isatty() and not os.environ.get('NO_COLOR')
        if on and _IS_WIN:
            on = _enable_windows_vt() or bool(os.environ.get('WT_SESSION'))
        self.on = on

    def __getattr__(self, name):
        code = Style.PALETTE.get(name)
        if code is None:
            raise AttributeError(name)
        return lambda text: f'\x1b[{code}m{text}\x1b[0m' if self.on else str(text)


PATH_HUES = ('cyan', 'violet', 'bone', 'steel')
KIND_GLYPH = {'wired': '═', 'wireless': '≋', 'tunnel': '⊂', 'virtual': '◇',
              'loopback': '↺', 'unknown': '·'}


def banner(st, subtitle):
    mark = st.cyan('●━━') + st.dim('╋') + st.cyan('━━●')
    title = st.bold(st.ink('N E T W O R K   N A T I O N'))
    print(f'\n  {mark}  {title}  {st.dim("v" + VERSION)}')
    print(f'  {st.dim("─" * 7)}  {st.dim(subtitle)}\n')


def _safe_streams():
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(errors='replace')
        except Exception:
            pass


def save_report(result, directory=RUNS_DIR):
    os.makedirs(directory, exist_ok=True)
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    slug = re.sub(r'[^A-Za-z0-9_-]+', '-', result.get('label') or result.get('kind', 'run')).strip('-')
    path = os.path.join(directory, f'{stamp}_{slug[:40] or "run"}.json')
    n = 2
    while os.path.exists(path):
        path = os.path.join(directory, f'{stamp}_{slug[:40] or "run"}_{n}.json')
        n += 1
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump(result, fh, indent=2)
    return path


# --------------------------------------------------------------------------
# Latency probe (small sequential exchanges, like inference RPC)
# --------------------------------------------------------------------------

def _percentile(values, pct):
    if not values:
        return None
    ordered = sorted(values)
    k = (len(ordered) - 1) * pct / 100
    lo, hi = int(k), min(int(k) + 1, len(ordered) - 1)
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (k - lo)


