"""Lossless references to entries in independently retained publisher ZIPs."""
import hashlib
import io
import json
import os
import re
import tempfile
import zipfile

OBJECT = re.compile(r'objects/([0-9a-f]{2})/([0-9a-f]{64})\.(?:gz|zst)\Z')
# shortcut: retain unusually large archives and entries as standalone objects, enlarge the bounds after measuring memory use
MAX_ARCHIVE = 64 * 1024**2
MAX_MEMBER = 128 * 1024**2


def archive_path(root, key):
    match = OBJECT.fullmatch(key)
    path = root / key
    if not match or match[1] != match[2][:2] or not path.is_file():
        raise ValueError('archive_member_parent_not_independent')
    return path


def open_archive(root, key):
    from .compression import reader
    path = archive_path(root, key)
    with reader(path) as source:
        raw = source.read(MAX_ARCHIVE + 1)
    if len(raw) > MAX_ARCHIVE or hashlib.sha256(raw).hexdigest() != path.stem:
        raise ValueError('archive_member_parent_integrity_failure')
    return zipfile.ZipFile(io.BytesIO(raw))


def describe(archive, key, ordinal):
    entry = archive.infolist()[ordinal]
    if entry.is_dir() or entry.file_size > MAX_MEMBER:
        raise ValueError('unsupported_archive_member')
    with archive.open(entry) as stream:
        sha = hashlib.file_digest(stream, 'sha256').hexdigest()
    return {'archive': key, 'ordinal': ordinal, 'bytes': entry.file_size, 'sha256': sha}


def read_member(path):
    with path.with_suffix('.zipref').open('rb') as source:
        raw = source.read(2049)
    if len(raw) > 2048:
        raise ValueError('archive_member_invalid_reference')
    record = json.loads(raw)
    if (path.stem != record['sha256'] or path.parent.name != path.stem[:2]
            or not 0 <= record['bytes'] <= MAX_MEMBER or record['ordinal'] < 0):
        raise ValueError('archive_member_invalid_reference')
    with open_archive(path.parents[2], record['archive']) as archive:
        entry = archive.infolist()[record['ordinal']]
        if entry.is_dir() or entry.file_size != record['bytes']:
            raise ValueError('archive_member_size_mismatch')
        with archive.open(entry) as source:
            payload = source.read(record['bytes'] + 1)
    if len(payload) != record['bytes'] or hashlib.sha256(payload).hexdigest() != path.stem:
        raise ValueError('archive_member_integrity_failure')
    return payload


def install_reference(path, record):
    path.parent.mkdir(parents=True, exist_ok=True)
    ref = path.with_suffix('.zipref')
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as target:
        temporary = target.name
        try:
            target.write(json.dumps(record, sort_keys=True).encode())
            target.flush()
            os.fsync(target.fileno())
            target.close()
            try:
                os.link(temporary, ref)
            except FileExistsError:
                pass
            if os.name != 'nt':
                folder = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
                try:
                    os.fsync(folder)
                finally:
                    os.close(folder)
        finally:
            os.unlink(temporary)
