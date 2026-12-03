"""Encode complete JSONL records in independently seekable zstd frames."""
import hashlib
import struct

import zstandard

BLOCK_ROWS = 1024
BLOCK_BYTES = 8 * 1024 * 1024
MAX_RECORD_BYTES = 128 * 1024 * 1024
INDEX = struct.Struct('<QQIII32s')


class SourceBlocks:
    def __init__(self, data, index=None, before_write=None):
        self.data = data
        self.index = index
        self.before_write = before_write
        self.compressor = zstandard.ZstdCompressor(level=3)
        self.rows = []
        self.size = 0
        self.first = 0

    def write(self, row):
        if len(row) > MAX_RECORD_BYTES:
            raise ValueError('source_projection_record_bound')
        if self.rows and (len(self.rows) >= BLOCK_ROWS or self.size + len(row) > BLOCK_BYTES):
            self.flush()
        self.rows.append(row)
        self.size += len(row)

    def flush(self):
        if not self.rows:
            return
        frame = self.compressor.compress(b''.join(self.rows))
        if self.before_write:
            self.before_write(len(frame))
        if self.index is not None:
            self.index.write(INDEX.pack(self.first, self.data.tell(), len(frame), self.size,
                                        len(self.rows), hashlib.sha256(frame).digest()))
        self.data.write(frame)
        self.first += len(self.rows)
        self.rows.clear()
        self.size = 0

    def close(self):
        self.flush()
