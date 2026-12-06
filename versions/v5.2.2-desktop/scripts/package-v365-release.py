"""Package accepted v3.6.5 desktop only; never build, train or grant acceptance."""
import hashlib
import json
from pathlib import Path
import runpy
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'artifacts/v365-long-suit-entry'
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    archive = ROOT / 'release/BridgeLab-v3.6.5-desktop.zip'
    sidecar = archive.with_suffix('.sha256')
    delivery = EVIDENCE / 'FINAL_DELIVERY.json'
    for path in [archive, sidecar, delivery]:
        if path.exists():
            raise RuntimeError('Preserve existing output: ' + str(path))
    verified = runpy.run_path(str(ROOT / 'scripts/verify-v365-delivery.py'))['verify']()
    files = dict(verified['frozenPayload'])
    files.update(verified['acceptedReceipts'])
    acceptance_name = (EVIDENCE / 'FINAL_ACCEPTANCE.json').relative_to(ROOT).as_posix()
    files[acceptance_name] = verified['finalAcceptanceSHA256']
    manifest = {'version': '3.6.5', 'baselineVersion': '3.6.4', 'accepted': True,
                'scope': 'desktop; public-information long-suit establishment and necessary entry; old certificate priority; no model training or new mother deals',
                'finalAcceptanceSHA256': verified['finalAcceptanceSHA256'],
                'files': [{'path': name, 'bytes': (ROOT / name).stat().st_size, 'sha256': digest}
                          for name, digest in sorted(files.items())]}
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode('utf-8')
    prefix = 'BridgeLab-v3.6.5/'
    archive.parent.mkdir(exist_ok=True)
    with ZipFile(archive, 'x', ZIP_DEFLATED, compresslevel=6) as package:
        for name, digest in sorted(files.items()):
            data = (ROOT / name).read_bytes()
            if hashlib.sha256(data).hexdigest() != digest:
                raise RuntimeError('Input changed during packaging: ' + name)
            package.writestr(prefix + name, data)
        package.writestr(prefix + 'release-manifest.json', manifest_bytes)
    with ZipFile(archive) as package:
        if package.testzip() is not None:
            raise RuntimeError('ZIP CRC failed; preserve output for diagnosis')
        expected_names = {prefix + name for name in files} | {prefix + 'release-manifest.json'}
        if set(package.namelist()) != expected_names or len(package.namelist()) != len(expected_names):
            raise RuntimeError('ZIP inventory mismatch')
        for name, digest in files.items():
            if hashlib.sha256(package.read(prefix + name)).hexdigest() != digest:
                raise RuntimeError('ZIP file hash mismatch: ' + name)
        if package.read(prefix + 'release-manifest.json') != manifest_bytes:
            raise RuntimeError('ZIP manifest mismatch')
    for name, digest in files.items():
        if sha(ROOT / name) != digest:
            raise RuntimeError('Input changed after packaging: ' + name)
    digest = sha(archive)
    with sidecar.open('x', encoding='utf-8') as handle:
        handle.write(digest + '  ' + archive.name + '\n')
    report = {'version': '3.6.5', 'scope': 'accepted-desktop-package-only',
              'archive': archive.relative_to(ROOT).as_posix(), 'sha256': digest,
              'bytes': archive.stat().st_size, 'files': len(files),
              'crcVerified': True, 'allFileHashesVerified': True,
              'finalAcceptanceSHA256': verified['finalAcceptanceSHA256'],
              'manifestSHA256': hashlib.sha256(manifest_bytes).hexdigest(), 'mobilePackageVerified': False,
              'note': 'Delivery receipt excluded from acceptance and archive to avoid hash cycles.'}
    with delivery.open('x', encoding='utf-8') as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2)
        handle.write('\n')
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
