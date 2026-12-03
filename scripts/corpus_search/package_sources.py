"""Open a registered source shard from its original or seekable representation."""
from contextlib import contextmanager
import hashlib

import zstandard
from cancellation import check_cancelled


def verify_decoded(source, receipt):
    sha = hashlib.sha256()
    length = 0
    with zstandard.ZstdDecompressor().stream_reader(source, closefd=False) as decoded:
        while block := decoded.read(1024 * 1024):
            check_cancelled()
            length += len(block)
            if length > receipt['uncompressed_bytes']:
                raise ValueError('package_source_reconstruction_mismatch')
            sha.update(block)
    if (length, sha.hexdigest()) != (receipt['uncompressed_bytes'], receipt['uncompressed_sha256']):
        raise ValueError('package_source_reconstruction_mismatch')


@contextmanager
def open_records(package, kind, part, receipt):
    name = 'corpus/' + receipt['path']
    try:
        path = package.checked(name, receipt)
    except FileNotFoundError:
        if kind not in ('chunks', 'inventory', 'prepared'):
            raise
        registered = package.files[name]
        if (registered['bytes'], registered['sha256']) != (receipt['bytes'], receipt['sha256']):
            raise ValueError('package_projection_receipt_mismatch')
        path = (package.root / 'source-records' / f'{kind}-{part:06d}' / 'records.zst').resolve(strict=True)
        if not path.is_relative_to(package.root):
            raise ValueError('package_source_path_invalid')
        # A historic manifest pins the original compression. Authenticate the
        # complete decoded shard before exposing any row from another encoding.
        with path.open('rb') as source:
            verify_decoded(source, receipt)
            source.seek(0)
            yield source
    else:
        with path.open('rb') as source:
            yield source
