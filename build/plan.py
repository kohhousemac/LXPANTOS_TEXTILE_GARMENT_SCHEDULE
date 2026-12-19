#!/usr/bin/env python3
"""Decide which dashboard datasets need downloading.

Usage: python3 build/plan.py <datasets_dir>

<datasets_dir> holds one <id>.json per document of the dashboard's "datasets"
collection (ArtifactData list with out_dir). A dataset is a target when its
source blob id differs from the one recorded in build/sync_state.json (or it
has no record yet). Prints one "<id> <blob_id>" line per target, then
"targets: N" on stderr.
"""
import json, sys
from pathlib import Path

STATE = Path(__file__).resolve().parent / 'sync_state.json'

def load_docs(d):
    out = {}
    for f in sorted(Path(d).glob('*.json')):
        doc = json.loads(f.read_text(encoding='utf-8'))
        doc = doc.get('data', doc)
        url = (doc.get('source') or {}).get('url') or ''
        blob = url.rsplit('/', 1)[-1] if url.startswith('/_blob/') else ''
        if blob:
            out[f.stem] = blob
    return out

def main(d):
    state = json.loads(STATE.read_text(encoding='utf-8')) if STATE.exists() else {}
    n = 0
    for ds, blob in load_docs(d).items():
        if state.get(ds) != blob:
            print(ds, blob); n += 1
    print(f'targets: {n}', file=sys.stderr)

if __name__ == '__main__':
    main(sys.argv[1])
