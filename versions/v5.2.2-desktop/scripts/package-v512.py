"""Package the approved v5.1.2 desktop freeze with a verified file manifest."""

from pathlib import Path
import hashlib
import json
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parent.parent
EVIDENCE = Path('artifacts/v512-prompt-clarity')
VERSION = '5.1.2'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


subprocess.run(['node', str(ROOT / 'scripts/verify-v512.mjs')], cwd=ROOT, check=True)
freeze_path = ROOT / EVIDENCE / 'FINAL_SOURCE_FREEZE.json'
freeze = json.loads(freeze_path.read_text(encoding='utf-8'))
generation = freeze['buildGeneration']
files = {**freeze['files'], **{'dist/' + name: digest for name, digest in freeze['distFiles'].items()}}
files.update({
    (EVIDENCE / 'BASELINE_FILES.json').as_posix(): freeze['baselineSHA256'],
    (EVIDENCE / 'SOURCE_BASELINE_V511.json').as_posix(): freeze['priorFreezeSHA256'],
    (EVIDENCE / 'FINAL_ACCEPTANCE.json').as_posix(): freeze['acceptanceSHA256'],
    (EVIDENCE / 'FINAL_SOURCE_FREEZE.json').as_posix(): read_sha(freeze_path),
    (EVIDENCE / f'TYPECHECK-{generation}.json').as_posix(): freeze['typecheckSHA256'],
    (EVIDENCE / 'builds' / generation / 'BUILD.json').as_posix(): freeze['buildReceiptSHA256'],
})
files.update(freeze['unitEvidence'])
manifest = {
    'version': VERSION,
    'files': dict(sorted(files.items())),
    'mainBundle': freeze['mainBundle'],
    'mainSHA256': freeze['mainSHA256'],
}
release = ROOT / 'release'
release.mkdir(exist_ok=True)
archive = release / f'BridgeLab-v{VERSION}-desktop.zip'
pending = archive.with_suffix('.zip.partial')
sidecar = release / (archive.name + '.sha256')
verification = release / 'PACKAGE_VERIFICATION.json'
for destination in (archive, pending, sidecar, verification):
    if destination.exists():
        raise FileExistsError(f'Preserve existing release or staging output: {destination}')

with zipfile.ZipFile(pending, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as package:
    for name in sorted(files):
        package.write(ROOT / name, name)
    package.writestr('RELEASE_MANIFEST.json', json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
with zipfile.ZipFile(pending) as package:
    assert package.testzip() is None
    names = package.namelist()
    assert len(names) == len(set(names))
    assert set(names) == set(files) | {'RELEASE_MANIFEST.json'}
    assert json.loads(package.read('RELEASE_MANIFEST.json')) == manifest
    for name, digest in files.items():
        assert sha(package.read(name)) == digest, name

digest = read_sha(pending)
pending.rename(archive)
sidecar.write_text(digest + '  ' + archive.name + '\n', encoding='utf-8')
verification.write_text(json.dumps({
    'version': VERSION,
    'status': 'passed',
    'archive': archive.name,
    'sha256': digest,
    'bytes': archive.stat().st_size,
    'verifiedFiles': len(files),
    'zipCRC': 'passed',
    'everyFileSHA256': 'passed',
    'nodeModulesIncluded': False,
}, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'status': 'passed', 'archive': str(archive), 'sha256': digest, 'files': len(files)}))
