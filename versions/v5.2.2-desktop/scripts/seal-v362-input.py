"""Freeze finished source/dist and the exact one-time mobile copy inputs."""
from pathlib import Path
import hashlib
import json
import re
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'artifacts/v362-feedback-cashing-20261111'
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
paths = [OUT / 'FINAL_SOURCE_FREEZE_002.json', OUT / 'FINAL_DESKTOP_INPUT_FREEZE_002.json']
assert all(not p.exists() for p in paths), 'Frozen generations must be preserved'
dist = {p.relative_to(ROOT / 'dist').as_posix(): sha(p) for p in (ROOT / 'dist').rglob('*') if p.is_file()}
main = re.search(r'assets/(index-[^\"\']+\.js)', (ROOT / 'dist/index.html').read_text(encoding='utf-8')).group(0)
source = {p.relative_to(ROOT).as_posix(): sha(p) for name in ['src', 'public'] for p in (ROOT / name).rglob('*') if p.is_file()}
stamp = datetime.now(timezone.utc).isoformat()
paths[0].write_text(json.dumps(dict(version='3.6.2', createdAt=stamp, files=source, distFiles=dist, mainBundle=main, mainSHA256=dist[main]), ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
inputs = set()
for name in ['src', 'public', 'scripts', 'tests', 'docs']:
    inputs.update(p for p in (ROOT / name).rglob('*') if p.is_file())
for name in ['README.md', 'LICENSE', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json', 'vite.config.ts', 'vendor/bridge-dds-LICENSE']:
    inputs.add(ROOT / name)
inputs.update(p for p in ROOT.iterdir() if p.is_file() and (p.suffix.lower() in {'.bat', '.cmd', '.ps1'} or re.match(r'^playwright.*\.config\.ts$', p.name)))
manifest = dict(version='3.6.2', createdAt=stamp,
                files={p.relative_to(ROOT).as_posix(): sha(p) for p in sorted(inputs)},
                distFiles=dist, mainBundle=main, mainSHA256=dist[main])
paths[1].write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
print(json.dumps(dict(sourceFiles=len(source), inputFiles=len(inputs), distFiles=len(dist), mainBundle=main, mainSHA256=dist[main], inputFreezeSHA256=sha(paths[1])), indent=2))
