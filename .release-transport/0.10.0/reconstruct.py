"""Restore exact approved release bytes from pinned previous public assets.

This is publisher transport tooling, never part of the desktop updater. It does
not build or sign software: every restored byte stream must match its local pin.
"""
import base64
import bz2
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import zipfile
import zlib


def digest(data):
    return hashlib.sha256(data).hexdigest()


def off_t(data):
    value = int.from_bytes(data, 'little')
    return -(value & ((1 << 63) - 1)) if value >> 63 else value


def apply_patch(old, patch):
    if patch[:8] != b'BSDIFF40':
        raise ValueError('Unexpected binary patch format')
    ctrl_len, diff_len, size = (off_t(patch[i:i+8]) for i in (8, 16, 24))
    if min(ctrl_len, diff_len, size) < 0 or size > 100_000_000:
        raise ValueError('Invalid binary patch bounds')
    ctrl = io.BytesIO(bz2.decompress(patch[32:32+ctrl_len]))
    diff = io.BytesIO(bz2.decompress(patch[32+ctrl_len:32+ctrl_len+diff_len]))
    extra = io.BytesIO(bz2.decompress(patch[32+ctrl_len+diff_len:]))
    output = bytearray()
    old_pos = 0
    while len(output) < size:
        block = ctrl.read(24)
        if len(block) != 24:
            raise ValueError('Truncated control block')
        x, y, seek = (off_t(block[i:i+8]) for i in (0, 8, 16))
        if min(x, y) < 0 or len(output)+x+y > size:
            raise ValueError('Invalid control block')
        values = bytearray(diff.read(x))
        if len(values) != x:
            raise ValueError('Truncated diff block')
        for i in range(x):
            if 0 <= old_pos+i < len(old):
                values[i] = (values[i]+old[old_pos+i]) & 255
        output.extend(values)
        output.extend(extra.read(y))
        old_pos += x+seek
    if len(output) != size:
        raise ValueError('Wrong binary patch length')
    return bytes(output)


def reconstruct(bundle_path, old_folder, output_folder):
    bundle = json.loads(gzip.decompress(Path(bundle_path).read_bytes()))
    if bundle['format'] != 'econtrol-approved-bytes-v1':
        raise ValueError('Invalid transport format')
    if bundle['version'] != '0.10.0' or bundle['previous_version'] != '0.9.3':
        raise ValueError('This transport is restricted to the approved revision')
    old_folder, output_folder = Path(old_folder), Path(output_folder)
    sources = {}
    for key, item in bundle['sources'].items():
        data = (old_folder/item['name']).read_bytes()
        if len(data) != item['size'] or digest(data) != item['sha256']:
            raise ValueError('Previous public asset failed verification: '+key)
        sources[key] = data
    with zipfile.ZipFile(io.BytesIO(sources['old_zip'])) as archive:
        sources['old_exe'] = archive.read('E-Control.exe')
    blobs = {key: base64.b64decode(value, validate=True) for key, value in bundle['blobs'].items()}
    if any(digest(data) != key for key, data in blobs.items()):
        raise ValueError('Corrupt transport blob')
    memo = {}

    def node(item):
        op = item[0]
        if op == 'copy':
            return sources[item[1]][item[2]:item[2]+item[3]]
        if op == 'blob':
            return blobs[item[1]]
        if op == 'patch':
            old = sources[item[1]][item[2]:item[2]+item[3]]
            return apply_patch(old, blobs[item[4]])
        if op == 'join':
            return b''.join(node(child) for child in item[1])
        if op == 'zlib':
            return zlib.compress(node(item[2]), item[1])
        if op == 'deflate':
            compressor = zlib.compressobj(item[1], zlib.DEFLATED, -15)
            return compressor.compress(node(item[2]))+compressor.flush()
        if op == 'ref':
            key = item[1]
            if key not in memo:
                memo[key] = node(bundle['nodes'][key])
            return memo[key]
        raise ValueError('Unsupported reconstruction operation')

    output_folder.mkdir(parents=True, exist_ok=True)
    for name, item in bundle['outputs'].items():
        if Path(name).name != name:
            raise ValueError('Unexpected output path')
        data = node(item['recipe'])
        if len(data) != item['size'] or digest(data) != item['sha256']:
            raise ValueError('Approved output failed verification: '+name)
        (output_folder/name).write_bytes(data)
        print('Restored and verified: '+name)
    return bundle


if __name__ == '__main__':
    reconstruct(*sys.argv[1:])

