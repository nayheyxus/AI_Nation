"""Reproducible gguf-tokenizer-kv-v1, stdlib only; see the versioned spec.

Reads the metadata section of a seekable GGUF v3 stream, never tensor data.
Only offsets/keys and fixed-size digests are retained, not tokenizer arrays.
"""
from __future__ import annotations

import hashlib
import math
import re
import struct
from dataclasses import dataclass

ALGORITHM = 'gguf-tokenizer-kv-v1'
DOMAIN = b'gguf-tokenizer-kv-v1\x00'
SCALARS = {0: 'B', 1: 'b', 2: 'H', 3: 'h', 4: 'I', 5: 'i',
           6: 'f', 7: '?', 10: 'Q', 11: 'q', 12: 'd'}


class TokenizerError(ValueError):
    pass


@dataclass(frozen=True)
class Limits:
    metadata_bytes: int = 256 * 1024 * 1024
    entries: int = 65536
    key_bytes: int = 4096
    string_bytes: int = 16 * 1024 * 1024
    array_items: int = 4_000_000


class _Reader:
    def __init__(self, stream, limits, endian):
        self.stream, self.limits, self.endian = stream, limits, endian

    def read(self, n):
        if n < 0 or self.stream.tell() + n > self.limits.metadata_bytes:
            raise TokenizerError('metadata byte bound')
        data = self.stream.read(n)
        if len(data) != n: raise TokenizerError('truncated metadata')
        return data

    def integer(self, fmt):
        return struct.unpack(self.endian + fmt, self.read(struct.calcsize(fmt)))[0]

    def string(self, emit, *, key=False):
        length = self.integer('Q')
        if length > (self.limits.key_bytes if key else self.limits.string_bytes):
            raise TokenizerError('string bound')
        emit(struct.pack('<Q', length))
        # Incremental decoding validates UTF-8 even across chunk boundaries.
        import codecs
        decoder = codecs.getincrementaldecoder('utf-8')('strict')
        pieces = [] if key else None
        left = length
        while left:
            chunk = self.read(min(left, 65536)); left -= len(chunk)
            decoder.decode(chunk, final=False)
            emit(chunk)
            if key: pieces.append(chunk)
        decoder.decode(b'', final=True)
        return b''.join(pieces) if key else None

    def value(self, typ, emit, *, element=False):
        if typ in SCALARS:
            fmt = SCALARS[typ]
            raw = self.read(struct.calcsize(fmt))
            if typ == 7 and raw not in (b'\x00', b'\x01'):
                raise TokenizerError('noncanonical boolean')
            value = struct.unpack(self.endian + fmt, raw)[0]
            if typ in (6, 12):
                if not math.isfinite(value): raise TokenizerError('nonfinite float')
                if value == 0: value = 0.0  # +0 and -0 are the same score.
            emit(struct.pack('<' + fmt, value))
        elif typ == 8:
            self.string(emit)
        elif typ == 9 and not element:
            item_type, count = self.integer('I'), self.integer('Q')
            if item_type not in SCALARS and item_type != 8:
                raise TokenizerError('invalid/nested array type')
            if count > self.limits.array_items: raise TokenizerError('array bound')
            emit(struct.pack('<IQ', item_type, count))
            for _ in range(count): self.value(item_type, emit, element=True)
        else:
            raise TokenizerError('unknown metadata type')


def fingerprint_stream(stream, *, limits=Limits()):
    """Return {algorithm, sha256, key_count}; unsupported input fails closed.

    Canonical digest = SHA256(domain || u64(key count) || for sorted UTF-8 keys:
    u64(key length) || key || SHA256(u32(type) || canonical value)).
    All lengths, type IDs and values are encoded little endian.
    """
    try:
        stream.seek(0)
        if stream.read(4) != b'GGUF': raise TokenizerError('GGUF magic required')
        version = stream.read(4)
        endian = '<' if version == b'\x03\x00\x00\x00' else '>' if version == b'\x00\x00\x00\x03' else None
        if endian is None: raise TokenizerError('only GGUF v3 is supported')
        reader = _Reader(stream, limits, endian)
        reader.integer('Q')  # tensor count is irrelevant; never traverse tensors.
        count = reader.integer('Q')
        if count > limits.entries: raise TokenizerError('metadata entry bound')
        keys, digests = set(), {}
        for _ in range(count):
            key = reader.string(lambda _: None, key=True)
            if not key or key in keys or not re.fullmatch(rb'[a-z0-9_]+(?:\.[a-z0-9_]+)*', key):
                raise TokenizerError('invalid/duplicate metadata key')
            keys.add(key)
            typ = reader.integer('I')
            selected = key.startswith(b'tokenizer.')
            value_hash = hashlib.sha256(struct.pack('<I', typ)) if selected else None
            reader.value(typ, value_hash.update if selected else lambda _: None)
            if selected: digests[key] = value_hash.digest()
        if not digests: raise TokenizerError('no tokenizer metadata')
        result = hashlib.sha256(DOMAIN + struct.pack('<Q', len(digests)))
        for key in sorted(digests):
            result.update(struct.pack('<Q', len(key))); result.update(key); result.update(digests[key])
        return {'algorithm': ALGORITHM, 'sha256': result.hexdigest(), 'key_count': len(digests)}
    except (UnicodeError, OSError, OverflowError, struct.error) as exc:
        raise TokenizerError('invalid GGUF metadata') from exc


def fingerprint(path, *, limits=Limits()):
    with open(path, 'rb') as stream:
        return fingerprint_stream(stream, limits=limits)


def embedded_templates_stream(stream, *, limits=Limits()):
    """Exact UTF-8 SHA-256 for explicitly selectable GGUF template keys.

    v1 supports string tokenizer.chat_template and string
    tokenizer.chat_template.<name>. Array/JSON template catalogues and runtime
    overrides are refused, never guessed. No tokenizer digest behavior changes.
    """
    fingerprint_stream(stream, limits=limits)  # validate the entire metadata first
    stream.seek(4)
    endian = '<' if stream.read(4) == b'\x03\x00\x00\x00' else '>'
    reader = _Reader(stream, limits, endian)
    reader.integer('Q'); count = reader.integer('Q')
    result = {}
    for _ in range(count):
        key = reader.string(lambda _: None, key=True)
        typ = reader.integer('I')
        selected = key == b'tokenizer.chat_template' or key.startswith(b'tokenizer.chat_template.')
        if selected:
            if typ != 8: raise TokenizerError('embedded template must be a UTF-8 string')
            length = reader.integer('Q')
            if not 0 < length <= 32768: raise TokenizerError('embedded template size bound')
            value = reader.read(length)
            value.decode('utf-8', 'strict')
            result[key.decode('ascii')] = hashlib.sha256(value).hexdigest()
        else:
            reader.value(typ, lambda _: None)
    if not result: raise TokenizerError('embedded GGUF template unavailable')
    return {'algorithm':'gguf-chat-template-utf8-v1', 'templates':result}
