"""Package this isolated UI release without replacing an earlier generation."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
subprocess.run([sys.executable, str(root / 'scripts/verify-table-delivery.py')], cwd=root, check=True)
release = root / 'release'
release.mkdir(exist_ok=True)
archive = release / 'BridgeLab-v3.3.3-desktop.zip'
assert not archive.exists(), 'Preserve an existing package; do not overwrite'
files = []
for folder in ['src', 'public', 'dist', 'scripts', 'tests', 'docs', 'vendor']:
    files.extend(p for p in (root / folder).rglob('*') if p.is_file() and not any(x in {'node_modules', '__pycache__', '.git'} for x in p.parts))
for name in ['README.md', 'LICENSE', 'index.html', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json', 'vite.config.ts', '启动BridgeLab-v3.3.3.cmd']:
    files.append(root / name)
files.extend(p for p in root.glob('playwright*.config.*') if p.is_file())
files.extend(p for p in (root / 'artifacts/v333-table-layout-20261110').rglob('*') if p.is_file() and p.suffix in {'.json', '.md', '.png', '.mjs', '.ts', '.log'})
files = sorted(set(files))
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
manifest = {'version': '3.3.3', 'scope': 'Table layout and completed-trick pause; AI and core unchanged', 'files': [{'path': p.relative_to(root).as_posix(), 'bytes': p.stat().st_size, 'sha256': sha(p)} for p in files]}
prefix = 'BridgeLab-v3.3.3/'
with ZipFile(archive, 'x', ZIP_DEFLATED, compresslevel=6) as package:
    for p in files:
        package.write(p, prefix + p.relative_to(root).as_posix())
    package.writestr(prefix + 'release-manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2))
with ZipFile(archive) as package:
    assert package.testzip() is None
    assert all(hashlib.sha256(package.read(prefix + row['path'])).hexdigest() == row['sha256'] for row in manifest['files'])
report = {'version': '3.3.3', 'archive': str(archive), 'bytes': archive.stat().st_size, 'files': len(files), 'allFileHashesVerified': True, 'crcVerified': True, 'sha256': sha(archive)}
(release / 'BridgeLab-v3.3.3-desktop.sha256').write_text(report['sha256'] + '  ' + archive.name + '\n', encoding='utf-8')
(release / 'DESKTOP_PACKAGE_VERIFICATION_v3.3.3.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
print(json.dumps(report))
