"""Explicit artifact preparation; observation only rechecks pinned receipts.

Windows pins deny write/delete sharing for the receipt lifetime. No persistent
stat-only cache, fallback rehash on a health poll, or unsigned disk cache exists.
Other platforms fail closed until they supply an equivalent immutable-file pin.
"""
from __future__ import annotations

import hashlib
import copy
import os
from pathlib import Path
import stat
import time

from adapters.molding_identity import digest, sha, IdentityError
from adapters import molding_identity as identity
from adapters.molding_tokenizer import fingerprint_stream, embedded_templates_stream


class ReceiptError(IdentityError):
    def __init__(self, message):
        super().__init__('RUNTIME_IDENTITY_UNKNOWN', message)


def _stat(value):
    return {k: getattr(value, k) for k in ('st_dev', 'st_ino', 'st_size', 'st_mtime_ns', 'st_ctime_ns')}


def _plain_path(path):
    path = Path(os.path.abspath(path))
    for part in (path, *path.parents):
        value = part.lstat()
        if stat.S_ISLNK(value.st_mode) or getattr(value, 'st_file_attributes', 0) & 0x400:
            raise ReceiptError('linked/reparse artifact path refused')
    if not path.is_file(): raise ReceiptError('regular artifact file required')
    return path


def _pin_windows(path):
    if os.name != 'nt': raise ReceiptError('immutable file pin is not implemented on this platform')
    import ctypes
    from ctypes import wintypes
    import msvcrt
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    close = kernel.CloseHandle
    close.argtypes = [wintypes.HANDLE]; close.restype = wintypes.BOOL
    # GENERIC_READ; FILE_SHARE_READ only; OPEN_EXISTING; OPEN_REPARSE_POINT.
    handle = create(str(path), 0x80000000, 1, None, 3, 0x00200000, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ReceiptError('cannot establish immutable read pin')
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        close(handle); raise
    return os.fdopen(fd, 'rb')



def _windows_by_handle_identity(handle):
    """Stable (volume_serial, file_index) from an open Windows handle.

    Uses GetFileInformationByHandle only. Not path string normalization.
    """
    if os.name != 'nt':
        raise ReceiptError('windows file identity unavailable')
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)

    class BY_HANDLE_FILE_INFORMATION(ctypes.Structure):
        _fields_ = [
            ('dwFileAttributes', wintypes.DWORD),
            ('ftCreationTime', wintypes.FILETIME),
            ('ftLastAccessTime', wintypes.FILETIME),
            ('ftLastWriteTime', wintypes.FILETIME),
            ('dwVolumeSerialNumber', wintypes.DWORD),
            ('nFileSizeHigh', wintypes.DWORD),
            ('nFileSizeLow', wintypes.DWORD),
            ('nNumberOfLinks', wintypes.DWORD),
            ('nFileIndexHigh', wintypes.DWORD),
            ('nFileIndexLow', wintypes.DWORD),
        ]

    GetFileInformationByHandle = kernel.GetFileInformationByHandle
    GetFileInformationByHandle.argtypes = [wintypes.HANDLE, ctypes.POINTER(BY_HANDLE_FILE_INFORMATION)]
    GetFileInformationByHandle.restype = wintypes.BOOL
    info = BY_HANDLE_FILE_INFORMATION()
    if not GetFileInformationByHandle(handle, ctypes.byref(info)):
        raise ReceiptError('pinned handle file identity unavailable')
    file_index = (int(info.nFileIndexHigh) << 32) | int(info.nFileIndexLow)
    return (int(info.dwVolumeSerialNumber), file_index)


def _windows_identity_from_fd(fd):
    import msvcrt
    return _windows_by_handle_identity(msvcrt.get_osfhandle(fd))


class PinnedReceipt:
    """Operator preparation hashes once. Every consumer must call check().

    Keep alive until explicit close or process exit. Receipt TTL is monotonic
    and cannot exceed 24 hours; renewing requires explicit preparation.
    """
    def __init__(self, path, *, expected_sha256, expected_size_bytes=None, tokenizer=False, ttl_s=3600):
        if not sha(expected_sha256) or type(ttl_s) is not int or not 1 <= ttl_s <= 86400:
            raise ValueError('receipt digest/TTL')
        if expected_size_bytes is not None and (type(expected_size_bytes) is not int or not 0 < expected_size_bytes <= 64 * 1024**3):
            raise ValueError('receipt expected size')
        self._path = _plain_path(path)
        self._stream = _pin_windows(self._path)
        self._expires = time.monotonic() + ttl_s
        try:
            self._stat = _stat(os.fstat(self._stream.fileno()))
            self._path_stat = _stat(self._path.stat())
            # CPython Windows path stat and fstat can expose different ctime
            # semantics. Bind each source to its own immutable preimage, while
            # requiring matching file ID, volume, size and last-write time.
            if any(self._stat[k] != self._path_stat[k] for k in ('st_dev','st_ino','st_size','st_mtime_ns')):
                raise ReceiptError('path and pinned handle refer to different artifacts')
            # Seal volume+file identity from the held pin handle at pin time. This is
            # the authoritative object identity for Desktop path equality — never a
            # later independent reopen of the receipt path.
            self._windows_file_identity = _windows_identity_from_fd(self._stream.fileno())
            if not 0 < self._stat['st_size'] <= 64 * 1024**3:
                raise ReceiptError('artifact size bound')
            if expected_size_bytes is not None and self._stat['st_size'] != expected_size_bytes:
                raise IdentityError('ARTIFACT_HASH_MISMATCH', 'prepared artifact size differs from explicit manifest')
            hasher = hashlib.sha256()
            for chunk in iter(lambda: self._stream.read(1024 * 1024), b''): hasher.update(chunk)
            if hasher.hexdigest() != expected_sha256:
                raise IdentityError('ARTIFACT_HASH_MISMATCH', 'prepared artifact differs from explicit manifest')
            self._tokenizer = fingerprint_stream(self._stream) if tokenizer else None
            self._templates = embedded_templates_stream(self._stream) if tokenizer else None
            self._sha = expected_sha256
            self._receipt_id = digest({'path':str(self._path), 'stat':self._stat, 'path_stat':self._path_stat, 'sha256':self._sha,
                                        'tokenizer':self._tokenizer, 'chat_templates':self._templates})
            self.check()
        except BaseException:
            self.close(); raise

    @property
    def path(self):
        return str(self._path)

    def check(self):
        if self._stream.closed or time.monotonic() >= self._expires:
            raise ReceiptError('artifact receipt closed/expired; explicit preparation required')
        path = _plain_path(self._path)
        if _stat(os.fstat(self._stream.fileno())) != self._stat or _stat(path.stat()) != self._path_stat:
            self.close()
            raise ReceiptError('artifact changed; cached fingerprint invalid')
        return {'receipt_id':self._receipt_id, 'sha256':self._sha,
                'size_bytes':self._stat['st_size'], 'tokenizer':copy.deepcopy(self._tokenizer),
                'chat_templates':copy.deepcopy(self._templates),
                'cache_policy':'windows-deny-write-delete-pin-v1'}

    def sealed_windows_file_identity(self):
        """Authoritative pin-time (volume_serial, file_index) for the held object.

        Re-validates that the held pin handle still matches pin-time ``_stat`` and
        still reports the sealed Windows file identity. Does not reopen the path
        and does not trust junction/path strings.
        """
        if self._stream.closed or time.monotonic() >= self._expires:
            raise ReceiptError('artifact receipt closed/expired; explicit preparation required')
        if _stat(os.fstat(self._stream.fileno())) != self._stat:
            self.close()
            raise ReceiptError('artifact changed; cached fingerprint invalid')
        current = _windows_identity_from_fd(self._stream.fileno())
        if current != self._windows_file_identity:
            self.close()
            raise ReceiptError('pinned handle identity drifted')
        return self._windows_file_identity

    def close(self):
        self._stream.close()

    def __enter__(self): return self
    def __exit__(self, *_): self.close()


class PinnedRuntimeBundle:
    """Own a pin for every declared distribution component; never load binaries.

    CPU option B: exact equality with all adjacent ggml-cpu-*.dll filenames,
    at preparation and every integrity check. No privileged module enumeration.
    """
    def __init__(self, root, *, bundle, ttl_s=3600):
        self._bundle = identity.runtime_bundle(bundle)
        self._bundle_id = identity.runtime_bundle_id(self._bundle)
        if not Path(root).is_absolute(): raise ReceiptError('absolute runtime root required')
        self._root = Path(os.path.abspath(root))
        self._pins, self._closed = {}, False
        self._cpu = {c['relative_path'] for c in self._bundle['components'] if c['role'] == 'cpu_backend'}
        try:
            self._check_cpu_set()
            for component in self._bundle['components']:
                self._pins[component['relative_path']] = PinnedReceipt(self._root/component['relative_path'],
                    expected_sha256=component['sha256'], expected_size_bytes=component['size_bytes'], ttl_s=ttl_s)
            self._receipt_id = digest({'algorithm':'pinned-runtime-bundle-receipt-v1',
                'runtime_bundle_id':self._bundle_id, 'component_receipts':self._component_receipts()})
            self.check()
        except BaseException:
            self.close()
            raise

    def _check_cpu_set(self):
        try:
            # Recheck root ancestry too: links/reparse points cannot retarget a
            # pinned distribution path to another tree.
            _plain_path(self._root/'llama-server.exe')
            actual = set()
            with os.scandir(self._root) as entries:
                for index, entry in enumerate(entries):
                    if index >= 4096: raise ReceiptError('runtime directory entry bound')
                    name = entry.name.lower()
                    if name.startswith('ggml-cpu-') and name.endswith('.dll'):
                        if name in actual: raise ReceiptError('duplicate CPU backend path')
                        actual.add(name)
            if actual != self._cpu: raise ReceiptError('runtime CPU backend set differs from manifest')
        except OSError:
            raise ReceiptError('runtime bundle component/directory unavailable') from None

    def _component_receipts(self):
        return [{'relative_path':component['relative_path'],
                 'receipt_id':self._pins[component['relative_path']].check()['receipt_id']}
                for component in self._bundle['components']]

    @property
    def path(self): return str(self._root/'llama-server.exe')

    def check(self):
        if self._closed: raise ReceiptError('runtime bundle receipt closed; explicit preparation required')
        try:
            self._check_cpu_set()
            receipts = self._component_receipts()
            self._check_cpu_set()
            primary = self._pins['llama-server.exe'].check()
            if digest({'algorithm':'pinned-runtime-bundle-receipt-v1','runtime_bundle_id':self._bundle_id,
                       'component_receipts':receipts}) != self._receipt_id:
                raise ReceiptError('runtime component receipt changed')
            return {**primary, 'receipt_id':self._receipt_id, 'runtime_bundle_id':self._bundle_id,
                    'runtime_bundle':copy.deepcopy(self._bundle), 'component_receipts':receipts,
                    'cache_policy':'windows-deny-write-delete-bundle-pin-v1'}
        except (OSError, ValueError):
            self.close()
            raise ReceiptError('runtime bundle changed/unavailable; explicit preparation required') from None

    def close(self):
        self._closed = True
        for pin in self._pins.values(): pin.close()

    def __enter__(self): return self
    def __exit__(self, *_): self.close()
