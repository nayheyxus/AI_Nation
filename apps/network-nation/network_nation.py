#!/usr/bin/env python3
"""Network Nation Desktop R1. Offline Windows LAN measurement application.

Evolved from the recovered Desktop v0.3; original files are in _restore/v0.3.
Python 3.9+ and standard library only. No persistent service or network changes.
"""
import argparse
import copy
import json
import os
import platform
import re
import secrets
import signal
import socket
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from nn_common import VERSION, APP, HERE, UI_FILE, RUNS_DIR, Style, banner, human, save_report, now_iso, payload_slice
from nn_system import inspect_network, describe_paths, ipv4, route_for, physical_verdict
from nn_transport import BenchRun, PayloadServer, Server, comparison


def load_config(path):
    with open(path, encoding='utf-8-sig') as file:
        data = json.load(file)
    if not isinstance(data, dict):
        raise ValueError('configuration must be a JSON object')
    return data


def legacy_paths(url, sources):
    parsed = urlsplit(url)
    if parsed.scheme != 'http' or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in ('','/','/payload'):
        raise ValueError('use http://IPv4:PORT/payload')
    destination = ipv4(parsed.hostname)
    return [{'source': ipv4(s), 'destination': destination, 'port': parsed.port or 80} for s in sources]


RUN_OPTIONS = ('mib','workers','chunk_kib','timeout','deadline_seconds','strategy','label','mode','count','request_bytes','counters')


class Lab:
    def __init__(self, runs_dir=RUNS_DIR, inventory=None):
        self.runs_dir, self.lock = str(runs_dir), threading.RLock()
        self.inventory = inspect_network() if inventory is None else inventory
        self.paths = describe_paths(self.inventory)
        self.server = PayloadServer()
        self.run, self.suite, self.busy, self.last_saved = None, None, None, None
        self.worker = None
        self.cancel_event = threading.Event()

    def rescan(self):
        if self.busy:
            raise ValueError('wait for or cancel the current experiment before rescanning')
        self.inventory = inspect_network()
        self.paths = describe_paths(self.inventory)

    def state(self, since=0):
        with self.lock:
            return {'app': APP, 'version': VERSION, 'hostname': socket.gethostname(),
                    'platform': platform.system(), 'paths': self.paths,
                    'discovery_errors': self.inventory.get('errors', []),
                    'default_route': next((p['address'] for p in self.paths if p['default_route']), None),
                    'server': self.server.snapshot(), 'run': self.run.snapshot(since) if self.run else None,
                    'suite': copy.deepcopy(self.suite), 'latency': None,
                    'busy': self.busy, 'last_saved': self.last_saved}

    def prepare(self, body):
        if not isinstance(body, dict):
            raise ValueError('expected a configuration object')
        if body.get('retries', 0):
            raise ValueError('R1 measurements do not retry failed blocks')
        paths = body.get('paths') or legacy_paths(str(body.get('url', '')), body.get('sources') or [])
        return dict(paths=paths, inventory=self.inventory, **{k:body[k] for k in RUN_OPTIONS if k in body})

    def start(self, body, suite=False):
        config = self.prepare(body)
        # Validate every run before claiming the worker or sending any traffic.
        runs = []
        label = config.get('label', '') or ('comparison' if suite else 'run')
        if suite:
            if len(config['paths']) < 2:
                raise ValueError('comparison needs at least two selected paths')
            for path in config['paths']:
                cfg = dict(config, paths=[path], label=label + ' - ' + str(path.get('id', path['source'])) + ' only')
                runs.append(BenchRun(**cfg))
        runs.append(BenchRun(**dict(config, label=label + (' - combined' if suite else ''))))
        with self.lock:
            if self.busy:
                raise ValueError('an experiment is already running')
            self.busy = 'comparison' if suite else config.get('mode', 'bulk')
            self.cancel_event.clear()
            self.suite = {'total': len(runs), 'index': 0, 'labels': [r.label for r in runs], 'results': []} if suite else None
            self.run = runs[0]
            self.worker = threading.Thread(target=self._work, args=(runs,), daemon=False)
            self.worker.start()

    def _work(self, runs):
        results = []
        try:
            for i, run in enumerate(runs):
                with self.lock:
                    if self.cancel_event.is_set():
                        break
                    self.run = run
                    if self.suite:
                        self.suite['index'] = i
                result = run.run()
                results.append(result)
                if self.suite:
                    result['suite'] = {'index': i+1, 'of': len(runs)}
                    if i == len(runs)-1:
                        result['comparison'] = comparison(results)
                    with self.lock:
                        self.suite['results'].append({'label': run.label, 'goodput_mbps': result['goodput_mbps'], 'success': result['success']})
                self.last_saved = os.path.basename(save_report(result, self.runs_dir))
                if result['cancelled'] or result['deadline_exceeded']:
                    break
        except Exception as exc:
            self.run.error, self.run.state = str(exc), 'failed'
        finally:
            with self.lock:
                if self.suite:
                    self.suite.update(done=True, comparison=comparison(results), cancelled=self.cancel_event.is_set())
                self.busy = None

    def cancel(self):
        with self.lock:
            self.cancel_event.set()
            if self.run:
                self.run.cancel()

    def close(self):
        self.cancel()
        self.server.stop()
        if self.worker:
            self.worker.join(30)
            if self.worker.is_alive():
                raise RuntimeError('benchmark cleanup has not completed')

    def runs(self):
        out = []
        for path in sorted(Path(self.runs_dir).glob('*.json'), key=lambda p:p.stat().st_mtime, reverse=True)[:200]:
            try:
                data = load_config(path)
                row = {k:data.get(k) for k in ('kind','label','started_at','target','strategy','sources','goodput_mbps',
                    'duration_seconds','requested_bytes','verified_bytes','blocks_failed','success','loopback','version','mode','inference','comparison')}
                row['kind'] = 'transfer'
                row['file'] = path.name
                row['evidence'] = data.get('multipath_evidence', {}).get('verdict', 'unavailable')
                row['proof_status'] = data.get('multipath_evidence', {}).get('status', 'NOT YET VERIFIED')
                row['paths'] = {s:{k:v for k,v in p.items() if k not in ('connections','peer_before','peer_after','times')}
                                for s,p in data.get('paths', {}).items()}
                out.append(row)
            except (OSError, ValueError):
                continue
        return out


class DashboardHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'NetworkNationDashboardR1'

    def log_message(self, *args):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def valid_host(self):
        return self.headers.get('Host') in ('127.0.0.1:%s' % self.server.server_port, 'localhost:%s' % self.server.server_port)

    def send(self, status, body, content_type='application/json', download=None):
        if not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
        if download:
            self.send_header('Content-Disposition', 'attachment; filename="%s"' % download)
        self.send_header('Connection', 'close')
        self.end_headers()
        try:
            self.wfile.write(body)
        except OSError:
            pass
        self.close_connection = True

    def do_GET(self):
        if not self.valid_host():
            self.send(403, {'error': 'local dashboard host required'})
            return
        route = urlsplit(self.path)
        try:
            if route.path in ('/', '/index.html'):
                html = Path(UI_FILE).read_text(encoding='utf-8').replace('__NN_TOKEN__', self.server.token)
                self.send(200, html.encode(), 'text/html; charset=utf-8')
            elif route.path == '/api/state':
                since = int(parse_qs(route.query).get('since', ['0'])[0])
                self.send(200, self.server.lab.state(since))
            elif route.path == '/api/runs':
                self.send(200, {'runs': self.server.lab.runs(), 'dir': self.server.lab.runs_dir})
            elif route.path == '/api/evidence':
                name = parse_qs(route.query).get('file', [''])[0]
                if not re.fullmatch(r'[A-Za-z0-9_.-]+\.json', name):
                    raise ValueError('invalid evidence filename')
                self.send(200, (Path(self.server.lab.runs_dir)/name).read_bytes(), download=name)
            elif route.path == '/api/discovery':
                self.send(200, self.server.lab.inventory, download='network-discovery.json')
            else:
                self.send(404, {'error': 'not found'})
        except (ValueError, OSError) as exc:
            self.send(400, {'error': str(exc)})

    def do_POST(self):
        origin = self.headers.get('Origin')
        if not self.valid_host() or self.headers.get('X-NN-Token') != self.server.token or (origin and origin not in
            ('http://127.0.0.1:%s' % self.server.server_port, 'http://localhost:%s' % self.server.server_port)):
            self.send(403, {'error': 'dashboard session token and local origin required'})
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 <= length <= 65536:
                raise ValueError('request too large')
            body = json.loads(self.rfile.read(length) or b'{}')
            if not isinstance(body, dict):
                raise ValueError('request must be an object')
            route, lab = urlsplit(self.path).path, self.server.lab
            if route == '/api/rescan':
                lab.rescan()
            elif route == '/api/server/start':
                if lab.busy:
                    raise ValueError('cannot change listeners during a benchmark')
                lab.server.start(body.get('bind', '127.0.0.1'), body.get('port', 8765), body.get('mib', 256), body.get('endpoints'))
            elif route == '/api/server/stop':
                if lab.busy:
                    raise ValueError('cancel the current benchmark before stopping its listener')
                lab.server.stop()
            elif route in ('/api/bench','/api/suite','/api/latency'):
                if route == '/api/latency':
                    body['mode'] = 'inference'
                lab.start(body, suite=route == '/api/suite')
            elif route == '/api/cancel':
                lab.cancel()
            elif route == '/api/peer':
                run = BenchRun(**lab.prepare(body))
                results = []
                for key,p in run.paths.items():
                    results.append({'path': key, 'source': p['source'], 'destination': p['destination'],
                                    'route': route_for(p['source'],p['destination']), 'peer': run._peer(p)})
                self.send(200, {'paths': results})
                return
            elif route == '/api/shutdown':
                lab.cancel()
                self.send(200, {'ok': True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            else:
                self.send(404, {'error': 'not found'})
                return
            self.send(200, {'accepted': True})
        except (ValueError, OSError, KeyError, TypeError) as exc:
            self.send(400, {'error': str(exc)})


def make_dashboard(port=8770, lab=None):
    server = Server(('127.0.0.1', port), DashboardHandler)
    server.token = secrets.token_urlsafe(32)
    server.lab = lab or Lab()
    return server


def cmd_dashboard(args):
    server = make_dashboard(args.port)
    url = 'http://127.0.0.1:%s/' % server.server_port
    banner(Style(), 'Desktop R1 - control room')
    print(url, flush=True)
    print('Exit application in the dashboard or Ctrl+C stops owned listeners and active tests.', flush=True)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever(poll_interval=.1)
    except KeyboardInterrupt:
        pass
    finally:
        server.lab.close()
        server.server_close()
    return 0


def write_json(path, data):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(data, indent=2), encoding='utf-8')


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(errors='replace')
    parser = argparse.ArgumentParser(description='Network Nation Desktop R1 - offline multipath measurement')
    sub = parser.add_subparsers(dest='command', required=True)
    discovery = sub.add_parser('discover', help='Read-only adapters, routes and counters')
    discovery.add_argument('--json')
    serve = sub.add_parser('serve', help='Start explicit endpoint listeners; stop with Ctrl+C')
    serve.add_argument('--listen', action='append', help='IPv4:PORT, repeat for each local physical endpoint')
    serve.add_argument('--bind', default='127.0.0.1')
    serve.add_argument('--port', type=int, default=8765)
    serve.add_argument('--mib', type=int, default=256)
    dashboard = sub.add_parser('dashboard')
    dashboard.add_argument('--port', type=int, default=8770)
    dashboard.add_argument('--no-browser', action='store_true')
    for command in ('bench','inference','compare','latency'):
        p = sub.add_parser(command)
        p.add_argument('--config', help='JSON explicit path pairs and repeatable settings')
        p.add_argument('--url', default='http://127.0.0.1:8765/payload')
        p.add_argument('--source', action='append')
        p.add_argument('--path', action='append', help='SOURCE,DESTINATION,PORT,IF_INDEX (repeat; IF_INDEX optional)')
        p.add_argument('--mib', type=int)
        p.add_argument('--workers', type=int)
        p.add_argument('--chunk-kib', type=int)
        p.add_argument('--timeout', type=float)
        p.add_argument('--deadline-seconds', type=float)
        p.add_argument('--count', type=int)
        p.add_argument('--request-bytes', type=int)
        p.add_argument('--strategy', choices=['adaptive','roundrobin'])
        p.add_argument('--mode', choices=['bulk','inference'])
        p.add_argument('--label')
        p.add_argument('--json')
        p.add_argument('--save', action='store_true')
        p.add_argument('--no-counters', action='store_true')
    args = parser.parse_args(argv)
    try:
        if args.command == 'discover':
            data = inspect_network()
            data['paths'] = describe_paths(data)
            if args.json:
                write_json(args.json, data)
            print(json.dumps(data, indent=2))
            return 0 if data['available'] else 2
        if args.command == 'dashboard':
            return cmd_dashboard(args)
        if args.command == 'serve':
            endpoints = []
            for endpoint in args.listen or []:
                address, port = endpoint.rsplit(':', 1)
                endpoints.append({'address': address, 'port': int(port)})
            server = PayloadServer()
            server.start(args.bind,args.port,args.mib,endpoints or None)
            print(json.dumps(server.snapshot(), indent=2), flush=True)
            print('Explicit test listeners only. Ctrl+C stops all listeners.', flush=True)
            try:
                while True:
                    time.sleep(.25)
            except KeyboardInterrupt:
                pass
            finally:
                server.stop()
            return 0
        cfg = load_config(args.config) if args.config else {}
        for key in RUN_OPTIONS:
            value = getattr(args, key, None)
            if value is not None:
                cfg[key] = value
        if args.command in ('inference','latency'):
            cfg['mode'] = 'inference'
        if args.path:
            cfg['paths'] = []
            for item in args.path:
                parts = item.split(',')
                if len(parts) not in (3,4):
                    raise ValueError('--path requires SOURCE,DESTINATION,PORT[,IF_INDEX]')
                entry = {'source': parts[0], 'destination': parts[1], 'port': int(parts[2])}
                if len(parts) == 4:
                    entry['interface_index'] = int(parts[3])
                cfg['paths'].append(entry)
        elif args.source:
            cfg['paths'] = legacy_paths(args.url, args.source)
        if args.no_counters:
            cfg['counters'] = False
        lab = Lab()
        lab.start(cfg, suite=args.command == 'compare')
        try:
            while lab.worker.is_alive():
                lab.worker.join(.2)
        except KeyboardInterrupt:
            lab.cancel()
            lab.worker.join(30)
        result = lab.run.result
        if not result:
            raise RuntimeError(lab.run.error or 'no benchmark result')
        if args.json:
            write_json(args.json, result)
        print('%s | %s / %s verified | %.3f Mb/s' % (result['multipath_evidence']['status'],
            human(result['verified_bytes']),human(result['requested_bytes']),result['goodput_mbps']))
        print('Evidence:', os.path.join(lab.runs_dir, lab.last_saved or ''))
        if result.get('comparison'):
            print(json.dumps(result['comparison'], indent=2))
        if result['error'] or result['failures']:
            print(result['error'] or result['failures'][0])
        return 0 if result['success'] and (not lab.suite or lab.suite.get('comparison', {}).get('valid')) else 2
    except (ValueError, OSError, KeyError, TypeError, RuntimeError) as exc:
        print('ERROR:', exc, file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
