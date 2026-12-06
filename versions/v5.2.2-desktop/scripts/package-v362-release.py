"""Package accepted v3.6.2 desktop only; never build, test or modify prior releases."""
import hashlib
import json
from pathlib import Path
import runpy
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'artifacts/v362-feedback-cashing-20261111'
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()

def main():
    release = ROOT / 'release'
    archive = release / 'BridgeLab-v3.6.2-desktop.zip'
    sidecar = release / 'BridgeLab-v3.6.2-desktop.sha256'
    delivery = EVIDENCE / 'FINAL_DELIVERY_002.json'
    for path in [archive, sidecar, delivery]:
        if path.exists():
            raise RuntimeError(f'Preserve existing output: {path}')
    # FINAL_ACCEPTANCE is a quality gate sealed before packaging, not package evidence.
    verified = runpy.run_path(str(ROOT / 'scripts/verify-v362-delivery.py'))['verify']()
    files = set()
    for folder in ['src', 'public', 'dist', 'scripts', 'tests', 'docs', 'vendor']:
        files.update(p for p in (ROOT / folder).rglob('*') if p.is_file()
                     and not any(x in {'node_modules', '__pycache__', '.git'} for x in p.parts))
    for name in ['README.md', 'LICENSE', 'index.html', 'package.json', 'package-lock.json',
                 'tsconfig.json', 'tsconfig.build.json', 'vite.config.ts', '启动BridgeLab-v3.6.2.cmd']:
        files.add(ROOT / name)
    files.update(p for p in ROOT.glob('playwright*.config.*') if p.is_file())
    files.update(p for p in EVIDENCE.rglob('*') if p.is_file()
                 and p.name not in {'FINAL_DELIVERY.json', 'FINAL_DELIVERY_002.json', 'FINAL_DELIVERY_RECEIPT.json'} and '__pycache__' not in p.parts
                 and p.suffix in {'.json', '.md', '.png', '.mjs', '.ts', '.log', '.txt'})
    files = sorted(files)
    # Seal source, public, build and all quality evidence immediately before writing.
    snapshot = {p: sha(p) for p in files}
    manifest = {'version': '3.6.2', 'baselineVersion': '3.6.1',
                'scope': 'Board feedback and reproduction loop; no defense candidate adopted; bidding, play, lessons and model weights unchanged',
                'files': [{'path': p.relative_to(ROOT).as_posix(), 'bytes': p.stat().st_size,
                           'sha256': snapshot[p]} for p in files]}
    release.mkdir(exist_ok=True)
    prefix = 'BridgeLab-v3.6.2/'
    with ZipFile(archive, 'x', ZIP_DEFLATED, compresslevel=6) as package:
        for p in files:
            data = p.read_bytes()
            if hashlib.sha256(data).hexdigest() != snapshot[p]:
                raise RuntimeError(f'Input changed while packaging: {p}')
            package.writestr(prefix + p.relative_to(ROOT).as_posix(), data)
        package.writestr(prefix + 'release-manifest.json', json.dumps(manifest, ensure_ascii=False, indent=2))
    with ZipFile(archive) as package:
        if package.testzip() is not None:
            raise RuntimeError('ZIP CRC failed; preserve failed output for diagnosis')
        for row in manifest['files']:
            if hashlib.sha256(package.read(prefix + row['path'])).hexdigest() != row['sha256']:
                raise RuntimeError(f'ZIP hash mismatch: {row["path"]}')
    for p, digest in snapshot.items():
        if sha(p) != digest:
            raise RuntimeError(f'Input changed after packaging: {p}')
    digest = sha(archive)
    sidecar.write_text(digest + '  ' + archive.name + '\n', encoding='utf-8')
    report = {'version': '3.6.2', 'scope': 'desktop-package-only',
              'archive': archive.relative_to(ROOT).as_posix(), 'sha256': digest,
              'bytes': archive.stat().st_size, 'files': len(files),
              'crcVerified': True, 'allFileHashesVerified': True,
              'finalAcceptanceSHA256': verified['finalAcceptanceSHA256'],
              'manifestSHA256': hashlib.sha256(json.dumps(manifest, ensure_ascii=False, indent=2).encode()).hexdigest(),
              'mobilePackageVerified': False,
              'note': 'External receipt excluded from ZIP and FINAL_ACCEPTANCE to avoid hash cycles.'}
    delivery.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    main()
