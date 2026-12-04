"""R1 extensions of the v0.3 deterministic standard-library HTTP transport."""
import concurrent.futures
import hashlib
import http.client
import ipaddress
import io
import errno
import json
import math
import os
import queue
import re
import select
import socket
import struct
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from nn_common import VERSION, payload_slice, now_iso, mbps, _percentile
from nn_system import IS_WINDOWS, ipv4, inspect_network, describe_paths, route_for, counter_delta, physical_verdict


class IntegrityError(RuntimeError):
    pass


def digest_for(start, length):
    digest = hashlib.sha256()
    for part in payload_slice(start, start + length):
        digest.update(part)
    return digest.hexdigest()


def bounded_int(value, low, high, name):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or int(value) != value or not low <= value <= high:
        raise ValueError('%s must be an integer in %s..%s' % (name, low, high))
    return int(value)


def bounded_float(value, low, high, name):
    value = float(value)
    if not math.isfinite(value) or not low <= value <= high:
        raise ValueError('%s must be in %s..%s' % (name, low, high))
    return value


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Exclusive listeners on Windows: never share a production port.
    allow_reuse_address = False

    def server_bind(self):
        if IS_WINDOWS:
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'NetworkNationR1'

    def setup(self):
        super().setup()
        self.connection.settimeout(5)
        self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.server.owner.track(self.connection, True)

    def finish(self):
        try:
            super().finish()
        finally:
            self.server.owner.track(self.connection, False)

    def log_message(self, *args):
        pass

    def endpoint(self):
        address, port = self.connection.getsockname()[:2]
        adapter = next((p for p in self.server.owner.paths if p['address'] == address), {})
        return {'address': address, 'port': port, 'adapter': adapter}

    def reply(self, status, body, ctype='application/json', headers=None):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Content-Type', ctype)
        self.send_header('Connection', 'close')
        self.end_headers()
        self.wfile.write(body)
        self.close_connection = True

    def receipt_headers(self):
        endpoint = self.endpoint()
        for key, value in {
            'X-NN-Server': self.server.owner.id,
            'X-NN-Source': self.client_address[0],
            'X-NN-Destination': endpoint['address'],
            'X-NN-Interface': endpoint['adapter'].get('if_index', ''),
            'X-NN-Run': self.headers.get('X-NN-Run', '')[:64],
        }.items():
            self.send_header(key, str(value))

    def do_GET(self):
        try:
            owner = self.server.owner
            if self.path == '/info':
                inventory = inspect_network() if owner.collect_evidence else owner.inventory
                if owner.collect_evidence:
                    owner.paths = describe_paths(inventory)
                self.reply(200, {'app': 'network-nation', 'version': VERSION, 'server_id': owner.id,
                    'hostname': socket.gethostname(), 'platform': os.name,
                    'payload_bytes': owner.mib * 1048576, 'endpoint': self.endpoint(),
                    'counters': inventory['counters'], 'inventory_available': inventory['available'],
                    'captured_at': inventory['captured_at']})
                return
            if self.path == '/ping':
                self.reply(200, b'pong', 'text/plain')
                return
            if self.path != '/payload':
                self.reply(404, {'error': 'not found'})
                return
            match = re.fullmatch(r'bytes=(\d+)-(\d+)', self.headers.get('Range', ''))
            if not match:
                self.reply(416, {'error': 'explicit byte range required'})
                return
            start, end = map(int, match.groups())
            total = owner.mib * 1048576
            if start > end or end >= total or end - start + 1 > 16 * 1048576:
                self.reply(416, {'error': 'range outside configured payload or >16 MiB'})
                return
            self.send_response(206)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(end - start + 1))
            self.send_header('Content-Range', 'bytes %s-%s/%s' % (start, end, total))
            self.send_header('Connection', 'close')
            self.receipt_headers()
            self.end_headers()
            for part in payload_slice(start, end + 1):
                self.wfile.write(part)
                owner.count(self.client_address[0], len(part))
            self.close_connection = True
        except (OSError, TimeoutError):
            self.close_connection = True

    def do_POST(self):
        try:
            if self.path != '/exchange':
                self.reply(404, {'error': 'not found'})
                return
            length = int(self.headers.get('Content-Length', '0'))
            offset = int(self.headers.get('X-NN-Offset', '0'))
            if not 1 <= length <= 1048576 or not 0 <= offset <= 2**32:
                self.reply(400, {'error': 'exchange size or offset out of bounds'})
                return
            body = self.rfile.read(length)
            if len(body) != length or hashlib.sha256(body).hexdigest() != digest_for(offset, length):
                self.reply(422, {'error': 'request integrity failed'})
                return
            self.send_response(200)
            self.send_header('Content-Length', str(length))
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Connection', 'close')
            self.receipt_headers()
            self.end_headers()
            self.wfile.write(body)
            self.server.owner.count(self.client_address[0], length)
            self.close_connection = True
        except (OSError, ValueError):
            self.close_connection = True


class PayloadServer:
    """Owns explicit endpoints and every accepted socket; no child processes."""
    def __init__(self, collect_evidence=True):
        self.collect_evidence = collect_evidence
        self.id = uuid.uuid4().hex
        self.servers, self.threads = [], []
        self.lock = threading.Lock()
        self.sockets = set()
        self.clients, self.bytes_sent, self.requests = {}, 0, 0
        self.started, self.mib = time.time(), 0
        self.inventory = {'available': False, 'captured_at': now_iso(), 'counters': {}}
        self.paths = []

    def track(self, sock, add):
        with self.lock:
            if add:
                self.sockets.add(sock)
            else:
                self.sockets.discard(sock)

    def count(self, client, size):
        with self.lock:
            self.bytes_sent += size
            self.requests += 1
            self.clients[client] = self.clients.get(client, 0) + size

    def start(self, bind='127.0.0.1', port=8765, mib=256, endpoints=None):
        if self.servers:
            raise ValueError('payload server already running')
        self.mib = bounded_int(mib, 1, 1024, 'payload MiB')
        endpoints = endpoints or [{'address': bind, 'port': port}]
        if not 1 <= len(endpoints) <= 4:
            raise ValueError('provide 1..4 explicit listeners')
        endpoints = [(ipv4(p['address']), bounded_int(p['port'], 1, 65535, 'port')) for p in endpoints]
        self.inventory = inspect_network() if self.collect_evidence else {
            'available': False, 'captured_at': now_iso(), 'counters': {}, 'adapters': [], 'addresses': [], 'interfaces': [], 'routes': []}
        self.paths = describe_paths(self.inventory)
        self.started = time.time()
        try:
            for address in endpoints:
                server = Server(address, Handler)
                server.owner = self
                self.servers.append(server)
            for server in self.servers:
                thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .1}, daemon=True)
                thread.start()
                self.threads.append(thread)
        except Exception:
            for server in self.servers:
                server.server_close()
            self.servers = []
            raise

    def stop(self):
        for server in self.servers:
            server.shutdown()
        with self.lock:
            sockets = list(self.sockets)
        for sock in sockets:
            close_socket(sock)
        for server in self.servers:
            server.server_close()
        for thread in self.threads:
            thread.join(2)
        self.servers, self.threads = [], []

    def snapshot(self):
        with self.lock:
            endpoints = [{'address': s.server_address[0], 'port': s.server_address[1]} for s in self.servers]
            return {'running': bool(endpoints), 'endpoints': endpoints, 'bind': endpoints[0]['address'] if endpoints else None,
                    'port': endpoints[0]['port'] if endpoints else None, 'mib': self.mib,
                    'url': 'http://%s:%s/payload' % (endpoints[0]['address'], endpoints[0]['port']) if endpoints else None,
                    'bytes_sent': self.bytes_sent, 'requests': self.requests, 'clients': dict(self.clients),
                    'uptime_seconds': time.time() - self.started}


def close_socket(sock):
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass
    try:
        sock.close()
    except OSError:
        pass


class InterruptibleReader(io.RawIOBase):
    """Poll the socket at bounded intervals instead of blocking Windows select()."""
    def __init__(self, sock):
        self.sock = sock

    def readable(self):
        return True

    def readinto(self, buffer):
        limit = time.perf_counter() + self.sock.operation_timeout
        while True:
            self.sock.owner_run.check_stop()
            remaining = limit - time.perf_counter()
            if remaining <= 0:
                raise TimeoutError('socket read timeout')
            if select.select([self.sock], [], [], min(.05,remaining))[0]:
                try:
                    return self.sock.recv_into(buffer)
                except BlockingIOError:
                    continue


class InterruptibleSocket(socket.socket):
    def makefile(self, mode='r', buffering=None, **kwargs):
        if mode != 'rb':
            raise ValueError('transport supports binary read streams only')
        return io.BufferedReader(InterruptibleReader(self), buffer_size=65536)


def constrain_socket(sock, index):
    # Set in NETWORK byte order; getsockopt returns HOST byte order on Windows.
    # https://learn.microsoft.com/en-us/windows/win32/winsock/ipproto-ip-socket-options
    sock.setsockopt(socket.IPPROTO_IP, 31, struct.pack('!I', index))
    return sock.getsockopt(socket.IPPROTO_IP, 31) == index


class SourceHTTPConnection(http.client.HTTPConnection):
    def __init__(self, path, timeout, run):
        super().__init__(path['destination'], path['port'], timeout=timeout)
        self.path_spec, self.run = path, run
        self.receipt = {}
        self.owned_socket = None

    def connect(self):
        self.run.check_stop()
        path = self.path_spec
        sock = InterruptibleSocket(socket.AF_INET, socket.SOCK_STREAM)
        sock.owner_run, sock.operation_timeout = self.run, self.timeout
        self.owned_socket = sock
        self.sock = sock
        self.run.track(sock, True)
        try:
            sock.setblocking(False)
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            index = path.get('intended_interface_index')
            constrained = False
            if IS_WINDOWS and index and not path['source'].startswith('127.'):
                # IP_UNICAST_IF=31, network byte order per Winsock. Per-socket only.
                constrained = constrain_socket(sock, index)
                if not constrained:
                    raise OSError('IP_UNICAST_IF read-back did not match requested interface')
            sock.bind((path['source'], 0))
            error = sock.connect_ex((path['destination'], path['port']))
            pending = (0, errno.EINPROGRESS, errno.EWOULDBLOCK, errno.EALREADY, 10035, 10036, 10037)
            if error not in pending:
                raise OSError(error, 'connection failed')
            limit = time.perf_counter()+self.timeout
            while error:
                self.run.check_stop()
                if time.perf_counter() >= limit:
                    raise TimeoutError('socket connect timeout')
                _, writable, failed = select.select([], [sock], [sock], .05)
                if writable or failed:
                    error = sock.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR)
                    if error:
                        raise OSError(error, 'connection failed')
            self.receipt = {'local_endpoint': list(sock.getsockname()), 'remote_endpoint': list(sock.getpeername()),
                            'constraint_index': index if constrained else None, 'constraint_verified': constrained,
                            'method': 'Winsock IP_UNICAST_IF set and read-back' if constrained else 'source bind only'}
            self.run.check_stop()
        except Exception:
            self.dispose()
            raise

    def close(self):
        # http.client calls close() immediately after a Connection: close header.
        # Defer that close until dispose(), keeping a live handle for shutdown()
        # while the response body is being read on another thread.
        pass

    def send(self, data):
        if self.sock is None:
            self.connect()
        pending = memoryview(data.encode('latin-1') if isinstance(data, str) else data)
        limit = time.perf_counter()+self.timeout
        while pending:
            self.run.check_stop()
            if time.perf_counter() >= limit:
                raise TimeoutError('socket send timeout')
            if select.select([], [self.sock], [], .05)[1]:
                try:
                    sent = self.sock.send(pending)
                except BlockingIOError:
                    continue
                if not sent:
                    raise OSError('socket closed while sending')
                pending = pending[sent:]

    def dispose(self):
        # HTTPConnection closes its socket reference after Connection: close headers,
        # but HTTPResponse may still be reading its file object. Keep the OS socket
        # registered through the entire body so cancellation can interrupt it.
        sock, self.owned_socket = self.owned_socket, None
        if sock:
            close_socket(sock)
            self.run.track(sock, False)
        super().close()


class BenchRun:
    """One bounded, cancellable experiment. No automatic retries or hidden failed attempts."""
    def __init__(self, paths, mib=64, workers=4, chunk_kib=1024, timeout=5, deadline_seconds=60,
                 strategy='adaptive', label='', mode='bulk', count=50, request_bytes=4096,
                 counters=True, inventory=None):
        if not isinstance(paths, list) or not 1 <= len(paths) <= 4:
            raise ValueError('select 1..4 explicit source/destination path pairs')
        self.mib = bounded_int(mib, 1, 1024, 'MiB')
        self.workers = bounded_int(workers, len(paths), 32, 'workers (at least one per path)')
        self.chunk_kib = bounded_int(chunk_kib, 64, 16384, 'chunk KiB')
        self.timeout = bounded_float(timeout, .1, 30, 'socket timeout')
        self.deadline_seconds = bounded_float(deadline_seconds, .1, 600, 'deadline seconds')
        self.count = bounded_int(count, 5, 1000, 'rounds')
        self.request_bytes = bounded_int(request_bytes, len(paths), 1048576, 'bytes per barrier')
        if strategy not in ('adaptive', 'roundrobin') or mode not in ('bulk', 'inference'):
            raise ValueError('invalid strategy or experiment mode')
        self.strategy, self.mode, self.label, self.use_counters = strategy, mode, str(label)[:80], bool(counters)
        self.inventory = inventory if inventory is not None else inspect_network()
        adapters = describe_paths(self.inventory)
        self.paths = {}
        for i, supplied in enumerate(paths):
            source, destination = ipv4(supplied['source']), ipv4(supplied['destination'])
            key = str(supplied.get('id') or source)
            if key in self.paths or not re.fullmatch(r'[A-Za-z0-9_. -]{1,64}', key):
                raise ValueError('path IDs must be unique, 1..64 letters, numbers, spaces, dot, underscore or hyphen')
            adapter = next((a for a in adapters if a['address'] == source), {})
            intended = supplied.get('interface_index', adapter.get('if_index'))
            if intended is not None:
                intended = bounded_int(intended, 1, 2**24, 'interface index')
            if adapter and intended != adapter.get('if_index'):
                raise ValueError('source address and intended adapter disagree')
            if adapter and not adapter.get('connected'):
                raise ValueError('%s is not connected; choose a connected local source' % adapter['interface'])
            self.paths[key] = {'source': source, 'destination': destination,
                'port': bounded_int(supplied['port'], 1, 65535, 'port'), 'intended_interface_index': intended,
                'interface': adapter.get('interface', 'Unknown'), 'kind': adapter.get('kind', 'unknown'),
                'adapter': adapter, 'bytes': 0, 'wire': 0, 'blocks_ok': 0, 'blocks_failed': 0,
                'retries': 0, 'times': [], 'connections': [], 'integrity_failures': 0}
        self.sources = list(self.paths)  # UI lane IDs; explicit IPs live in each path record.
        self.loopback = any(p['destination'].startswith('127.') or any(a['address'] == p['destination'] for a in adapters) for p in self.paths.values())
        self.total = self.mib * 1048576 if mode == 'bulk' else self.count * self.request_bytes
        chunk = self.chunk_kib * 1024
        self.pieces = [(x, min(chunk, self.total-x)) for x in range(0, self.total, chunk)] if mode == 'bulk' else []
        if mode == 'bulk' and len(self.pieces) < len(paths):
            raise ValueError('use at least one block per selected path (reduce chunk size or increase payload)')
        self.url = '; '.join('%s -> %s:%s' % (p['source'], p['destination'], p['port']) for p in self.paths.values())
        self.id, self.state, self.error, self.result = uuid.uuid4().hex, 'ready', None, None
        self.lock, self._cancel, self._expired = threading.RLock(), threading.Event(), threading.Event()
        self._sockets = set()
        self.samples, self.failures, self.barriers = [], [], []
        self.t0 = None
        self.transfer_start = None
        self.started_at = None

    def track(self, sock, add):
        with self.lock:
            if add:
                self._sockets.add(sock)
                if self._cancel.is_set() or self._expired.is_set():
                    close_socket(sock)
            else:
                self._sockets.discard(sock)

    def check_stop(self):
        if self._cancel.is_set():
            raise RuntimeError('operator cancelled')
        if self._expired.is_set():
            raise TimeoutError('experiment deadline exceeded')

    def cancel(self):
        self._cancel.set()
        self._close_active()

    def _close_active(self):
        with self.lock:
            sockets = list(self._sockets)
        for sock in sockets:
            close_socket(sock)

    def _sample(self):
        with self.lock:
            self.samples.append([round(time.perf_counter()-self.t0, 4), {s: self.paths[s]['wire'] for s in self.sources}])

    def snapshot(self, since=0):
        with self.lock:
            per = {key: {k: v for k, v in p.items() if k in ('source','destination','port','interface','kind','bytes','wire','blocks_ok','blocks_failed','retries')}
                   for key, p in self.paths.items()}
            for key, p in per.items():
                times = self.paths[key]['times']
                p['chunk_ms_mean'] = sum(times)*1000/len(times) if times else None
            return {'id': self.id, 'state': self.state, 'label': self.label, 'url': self.url,
                'strategy': self.strategy, 'mode': self.mode, 'total': self.total,
                'verified': sum(p['bytes'] for p in per.values()), 'wire': sum(p['wire'] for p in per.values()),
                'elapsed': self.result['duration_seconds'] if self.result else time.perf_counter()-self.t0 if self.t0 else 0,
                'sources': self.sources, 'paths': per, 'loopback': self.loopback,
                'samples': self.samples[max(0,since):], 'sample_index': len(self.samples),
                'result': self.result, 'error': self.error}

    def _peer(self, path):
        conn = SourceHTTPConnection(path, min(15, self.deadline_seconds), self)
        try:
            conn.request('GET', '/info', headers={'Connection': 'close'})
            response = conn.getresponse()
            body = response.read(1024*1024+1)
            if response.status != 200 or len(body) > 1024*1024:
                raise RuntimeError('invalid peer information reply')
            data = json.loads(body)
            if data.get('app') != 'network-nation':
                raise RuntimeError('endpoint is not a Network Nation test server')
            return data
        except Exception as exc:
            return {'error': str(exc)}
        finally:
            conn.dispose()

    def _fetch(self, key, start, size, exchange=False):
        self.check_stop()
        path = self.paths[key]
        conn = SourceHTTPConnection(path, self.timeout, self)
        t0 = time.perf_counter()
        try:
            headers = {'Connection': 'close', 'X-NN-Run': self.id}
            if exchange:
                body = b''.join(payload_slice(start, start+size))
                headers['X-NN-Offset'] = str(start)
                conn.request('POST', '/exchange', body=body, headers=headers)
            else:
                headers['Range'] = 'bytes=%s-%s' % (start, start+size-1)
                conn.request('GET', '/payload', headers=headers)
            response = conn.getresponse()
            if response.status != (200 if exchange else 206):
                raise RuntimeError('unexpected HTTP %s' % response.status)
            if int(response.getheader('Content-Length', '-1')) != size:
                raise IntegrityError('unexpected payload length')
            if not exchange:
                match = re.fullmatch(r'bytes (\d+)-(\d+)/(\d+)', response.getheader('Content-Range', ''))
                if not match or tuple(map(int, match.groups()[:2])) != (start, start+size-1) or int(match.group(3)) < self.total:
                    raise IntegrityError('invalid byte range or insufficient server payload')
            receipt = dict(conn.receipt)
            receipt.update({'server_id': response.getheader('X-NN-Server'), 'server_source': response.getheader('X-NN-Source'),
                'server_destination': response.getheader('X-NN-Destination'),
                'server_interface_index': int(response.getheader('X-NN-Interface') or 0),
                'run_id_matches': response.getheader('X-NN-Run') == self.id})
            if receipt['server_id'] and (not receipt['run_id_matches'] or receipt['server_source'] != path['source'] or receipt['server_destination'] != path['destination']):
                raise IntegrityError('peer endpoint receipt mismatch')
            digest, read = hashlib.sha256(), 0
            while read < size:
                self.check_stop()
                block = response.read(min(65536, size-read))
                if not block:
                    raise IntegrityError('short read: %s of %s' % (read, size))
                digest.update(block)
                read += len(block)
                with self.lock:
                    path['wire'] += len(block)
            if digest.hexdigest() != digest_for(start, size):
                raise IntegrityError('SHA-256 payload integrity verification failed')
            self.check_stop()
            elapsed = time.perf_counter()-t0
            with self.lock:
                path['bytes'] += read
                path['blocks_ok'] += 1
                path['times'].append(elapsed)
                # One receipt per stream, including endpoint and constraint evidence.
                path['connections'].append(receipt)
            return elapsed
        finally:
            conn.dispose()

    def _attempt(self, key, start, size, exchange=False):
        try:
            return self._fetch(key, start, size, exchange)
        except Exception as exc:
            with self.lock:
                self.paths[key]['blocks_failed'] += 1
                self.paths[key]['integrity_failures'] += isinstance(exc, IntegrityError)
                self.failures.append({'path': key, 'source': self.paths[key]['source'], 'offset': start,
                                      'bytes': size, 'error': str(exc), 'type': type(exc).__name__})
            return None

    def _bulk(self):
        # Reserve one block per path so a fast path cannot consume every block.
        shared = queue.Queue()
        queues = {key: queue.Queue() for key in self.sources}
        for i, piece in enumerate(self.pieces):
            if self.strategy == 'roundrobin' or i < len(self.sources):
                queues[self.sources[i % len(self.sources)]].put(piece)
            else:
                shared.put(piece)
        def worker(key):
            while not self._cancel.is_set() and not self._expired.is_set():
                try:
                    piece = queues[key].get_nowait()
                except queue.Empty:
                    try:
                        piece = shared.get_nowait()
                    except queue.Empty:
                        return
                # A failed path stops taking new work; its failure remains in the report.
                if self._attempt(key, *piece) is None:
                    return
        with concurrent.futures.ThreadPoolExecutor(max_workers=self.workers) as pool:
            futures = [pool.submit(worker, self.sources[w % len(self.sources)]) for w in range(self.workers)]
            for f in futures:
                f.result()

    def _inference(self):
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(self.paths)) as pool:
            for iteration in range(self.count):
                self.check_stop()
                t0, offset = time.perf_counter(), iteration*self.request_bytes
                futures = []
                for i, key in enumerate(self.sources):
                    size = self.request_bytes//len(self.paths) + (i < self.request_bytes % len(self.paths))
                    futures.append(pool.submit(self._attempt, key, offset, size, True))
                    offset += size
                # A real synchronization barrier: next round waits for all paths.
                times = [f.result() for f in futures]
                if any(t is None for t in times):
                    return
                self.barriers.append((time.perf_counter()-t0)*1000)

    def run(self, on_tick=None):
        if self.state != 'ready':
            raise RuntimeError('a benchmark may only be run once')
        self.state, self.t0, self.started_at = 'preparing', time.perf_counter(), now_iso()
        cpu_start, stop = time.process_time(), threading.Event()
        before, after = {}, {}
        def watchdog():
            while not stop.wait(.1):
                if time.perf_counter()-self.t0 >= self.deadline_seconds:
                    self._expired.set()
                    self._close_active()
                self._sample()
                if on_tick:
                    on_tick(self)
        watcher = threading.Thread(target=watchdog, daemon=True)
        watcher.start()
        transfer_seconds = 0
        try:
            if self.use_counters:
                for p in self.paths.values():
                    self.check_stop()
                    p['route_before'] = route_for(p['source'], p['destination'])
                    p['peer_before'] = self._peer(p)
                before = inspect_network()
                current_paths = describe_paths(before)
                for p in self.paths.values():
                    p['adapter'] = next((a for a in current_paths if a['address'] == p['source']), {})
            self.check_stop()
            self.state, self.transfer_start = 'running', time.perf_counter()
            self._bulk() if self.mode == 'bulk' else self._inference()
            transfer_seconds = time.perf_counter()-self.transfer_start
            self.check_stop()
            self.state = 'finalizing'
            if self.use_counters:
                after = inspect_network()
                final_paths = describe_paths(after)
                for p in self.paths.values():
                    p['adapter_after'] = next((a for a in final_paths if a['address'] == p['source']), {})
                    self.check_stop()
                    p['route_after'] = route_for(p['source'], p['destination'])
                    p['peer_after'] = self._peer(p)
        except Exception as exc:
            self.error = str(exc)
            if self.transfer_start and not transfer_seconds:
                transfer_seconds = time.perf_counter()-self.transfer_start
        finally:
            stop.set()
            watcher.join(2)
            self._close_active()
        seconds = time.perf_counter()-self.t0
        verified = sum(p['bytes'] for p in self.paths.values())
        success = verified == self.total and not self.failures and not self.error and not self._cancel.is_set() and not self._expired.is_set()
        for p in self.paths.values():
            times = p['times']
            p['goodput_mbps'] = mbps(p['bytes'], transfer_seconds)
            p['chunk_seconds_min'] = min(times) if times else None
            p['chunk_seconds_mean'] = sum(times)/len(times) if times else None
            p['chunk_seconds_max'] = max(times) if times else None
            p['latency'] = latency_summary([t*1000 for t in times])
        rates = [p['bytes']/sum(p['times']) for p in self.paths.values() if p['times']]
        for p in self.paths.values():
            rate = p['bytes']/sum(p['times']) if p['times'] else 0
            p['health'] = ('failed' if p['blocks_failed'] else 'no completed work' if not p['times']
                           else 'slow' if rates and rate < max(rates)*.5 else 'completed')
            p['health_rule'] = 'Slow means verified bytes per accumulated stream-second below half the fastest path; diagnostic only.'
        self.result = {'app': 'network-nation', 'version': VERSION, 'schema_version': 1,
            'kind': 'transfer', 'mode': self.mode, 'id': self.id, 'hostname': socket.gethostname(),
            'label': self.label, 'started_at': self.started_at, 'target': self.url, 'loopback': self.loopback,
            'sources': self.sources, 'strategy': self.strategy, 'workers': self.workers, 'chunk_kib': self.chunk_kib,
            'timeout': self.timeout, 'deadline_seconds': self.deadline_seconds, 'duration_seconds': seconds,
            'transfer_seconds': transfer_seconds, 'requested_bytes': self.total, 'verified_bytes': verified,
            'goodput_mbps': mbps(verified, transfer_seconds), 'end_to_end_goodput_mbps': mbps(verified, seconds),
            'paths': self.paths, 'paths_bytes': {k:p['bytes'] for k,p in self.paths.items()},
            'blocks_ok': sum(p['blocks_ok'] for p in self.paths.values()), 'blocks_failed': len(self.failures),
            'integrity_failures': sum(p['integrity_failures'] for p in self.paths.values()),
            'unverified_bytes': self.total-verified, 'retries_total': 0, 'failures': self.failures,
            'success': success, 'cancelled': self._cancel.is_set(), 'deadline_exceeded': self._expired.is_set(),
            'error': self.error, 'cpu_process_seconds': time.process_time()-cpu_start,
            'cpu_process_percent_one_core': 100*(time.process_time()-cpu_start)/seconds if seconds else 0,
            'cpu_scope': 'Python process only; excludes PowerShell evidence collection',
            'inventory_before': before, 'inventory_after': after,
            'adapter_counters_delta': counter_delta(before.get('counters', {}), after.get('counters', {})),
            'application_streams': sum(bool(p['bytes']) for p in self.paths.values()),
            'physical_test_status': 'PENDING' if self.loopback else 'MEASURED; see proof verdict',
            'inference': {'rounds_requested': self.count, 'rounds_complete': len(self.barriers),
                          'bytes_per_barrier': self.request_bytes, 'barriers_ms': self.barriers,
                          'latency': latency_summary(self.barriers),
                          'timing_scope': 'Includes TCP connection setup, echo payload, validation and synchronization'} if self.mode == 'inference' else None}
        self.result['multipath_evidence'] = physical_verdict(self.result)
        self.state = 'done' if success else 'cancelled' if self._cancel.is_set() else 'failed'
        self._sample()
        return self.result


def latency_summary(values):
    return {'p50_ms': _percentile(values, 50), 'p95_ms': _percentile(values, 95),
            'p99_ms': _percentile(values, 99), 'min_ms': min(values) if values else None,
            'max_ms': max(values) if values else None,
            'jitter_ms': sum(abs(a-b) for a,b in zip(values, values[1:]))/(len(values)-1) if len(values)>1 else None}


def comparison(results):
    valid = len(results) >= 3 and all(r['success'] for r in results)
    valid = valid and len({(r['mode'], r['requested_bytes'], r['workers'], r['chunk_kib'], r['strategy']) for r in results}) == 1
    if not valid:
        return {'valid': False, 'detail': 'Comparison requires completed single-path baselines and combined run with identical workload settings.'}
    best = max(results[:-1], key=lambda r: r['goodput_mbps'])
    gain = 100*(results[-1]['goodput_mbps']/best['goodput_mbps']-1) if best['goodput_mbps'] else None
    out = {'valid': True, 'best_single_mbps': best['goodput_mbps'], 'combined_mbps': results[-1]['goodput_mbps'],
           'combined_gain_percent': gain, 'interpretation': 'Application goodput comparison; physical proof is a separate verdict.'}
    if results[-1]['mode'] == 'inference':
        medians = [r['inference']['latency']['p50_ms'] for r in results]
        out['barrier_median_change_percent'] = 100*(medians[-1]/min(medians[:-1])-1) if min(medians[:-1]) else None
    return out
