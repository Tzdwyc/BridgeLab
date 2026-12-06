"""Read-only v3.6.5 guards; candidate freeze is explicit and never grants acceptance."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT.parent / 'v3.6.4-desktop'
EVIDENCE = ROOT / 'artifacts/v365-long-suit-entry'
VERSION = '3.6.5'
REQUIRED_CHECKS = ['changedTypecheck', 'desktopBuild', 'bundledWorker', 'modelHashes',
                   'productionSelectionParity', 'paired96', 'browserPlayWorker', 'stepLimit', 'scopePreserved',
                   'oldCertificatePriority', 'longSuitEntryScope', 'attributableRescue',
                   'outcomeGatesPassed', 'newFailuresReviewed']


def require(value, message):
    if not value:
        raise RuntimeError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def inventory(folder, relative_to=ROOT):
    result = {}
    if not folder.is_dir():
        return result
    for current, dirs, files in os.walk(folder, followlinks=False):
        dirs[:] = [d for d in dirs if d not in {'node_modules', '__pycache__', '.git', '.cache', 'vite-cache'}
                   and not Path(current, d).is_symlink()
                   and not (hasattr(Path(current, d), 'is_junction') and Path(current, d).is_junction())]
        for name in files:
            path = Path(current, name)
            require(not path.is_symlink(), 'Linked payload file rejected: ' + str(path))
            result[path.relative_to(relative_to).as_posix()] = sha(path)
    return dict(sorted(result.items()))


def payload():
    result = {}
    for name in ['src', 'public', 'dist', 'scripts', 'tests', 'docs', 'vendor']:
        result.update(inventory(ROOT / name))
    for name in ['README.md', 'LICENSE', 'index.html', 'package.json', 'package-lock.json',
                 'tsconfig.json', 'tsconfig.build.json', 'vite.config.ts', '启动BridgeLab-v3.6.5.cmd']:
        require((ROOT / name).is_file(), 'Missing payload: ' + name)
        result[name] = sha(ROOT / name)
    result.update({p.relative_to(ROOT).as_posix(): sha(p) for p in ROOT.glob('playwright*.config.*') if p.is_file()})
    return dict(sorted(result.items()))


def safe_receipt(name):
    path = (ROOT / name).resolve()
    require(path.is_relative_to(EVIDENCE.resolve()), 'Receipt must stay in candidate evidence: ' + name)
    require(name == path.relative_to(ROOT.resolve()).as_posix(), 'Receipt path must be canonical: ' + name)
    require(path.name not in {'FINAL_ACCEPTANCE.json', 'FINAL_DELIVERY.json'}, 'Circular receipt: ' + name)
    return path


def verify(source_only=False, build_only=False):
    if not source_only and not build_only:
        require((EVIDENCE / 'FINAL_ACCEPTANCE.json').is_file(), 'Candidate not accepted: FINAL_ACCEPTANCE.json is absent')
    policy_path = EVIDENCE / 'SOURCE_POLICY.json'
    policy = read(policy_path)
    require(policy.get('version') == VERSION and policy.get('baselineVersion') == '3.6.4', 'Wrong source policy')
    baseline = {**inventory(BASE / 'src', BASE), **inventory(BASE / 'public', BASE)}
    require(baseline == policy['baselineSourceFiles'], 'Formal baseline source/model changed')
    current = {**inventory(ROOT / 'src'), **inventory(ROOT / 'public')}
    require(current == policy['sourceFiles'], 'Candidate source differs from reviewed source policy')
    permitted = {'src/ui/App.tsx', 'src/ai/play-advisor-public-planning.ts'}
    require(all(current.get(name) == digest for name, digest in baseline.items() if name not in permitted),
            'Protected formal AI/SL/bidding/source changed outside version line and worker wrapper')
    require(all(name in baseline or name.startswith('src/ai/long-suit-entry/') for name in current),
            'Unexpected new source outside long-suit-entry selector')
    require((ROOT / 'src/ui/App.tsx').read_bytes() == (BASE / 'src/ui/App.tsx').read_bytes().replace(b'3.6.4', b'3.6.5'),
            'UI must contain only the version-line replacement')
    for name in ['index.html', 'vite.config.ts', 'scripts/start-desktop.mjs', 'scripts/serve.mjs']:
        require((ROOT / name).read_bytes() == (BASE / name).read_bytes().replace(b'3.6.4', b'3.6.5'),
                'Unexpected version metadata/launcher edit: ' + name)
    require((ROOT / 'package-lock.json').read_bytes() == (BASE / 'package-lock.json').read_bytes().replace(
            b'"version": "3.6.4"', b'"version": "3.6.5"'), 'Dependency lock changed outside root version')
    base_package, current_package = read(BASE / 'package.json'), read(ROOT / 'package.json')
    require(all(current_package.get(name) == base_package.get(name) for name in ['dependencies', 'devDependencies']),
            'Dependency/model training setup changed')
    require((ROOT / 'node_modules').resolve() == (BASE / 'node_modules').resolve(), 'Dependency junction target changed')
    require(all(current.get(name) == digest for name, digest in baseline.items() if name.startswith('public/')),
            'Model/public assets changed')
    require((ROOT / 'src/ai/play-advisor-core.ts').read_bytes() == (BASE / 'src/ai/play-advisor-core.ts').read_bytes(),
            'Formal play core changed')
    require(read(ROOT / 'package.json')['version'] == VERSION, 'Wrong package version')
    require((ROOT / '启动BridgeLab-v3.6.5.cmd').is_file(), 'Missing candidate launcher')
    report = {'version': VERSION, 'baselineVersion': '3.6.4', 'accepted': False,
              'scope': 'source-only' if source_only else 'build-only' if build_only else 'accepted-delivery',
              'sourceFiles': current, 'sourcePolicySHA256': sha(policy_path), 'baselineSourcePreserved': True}
    report['integrationComplete'] = policy.get('integrationComplete') is True
    if source_only:
        return report
    require(policy.get('integrationComplete') is True, 'Final reviewed planner integration is pending')
    integration_path = EVIDENCE / 'PLANNER_INTEGRATION.json'
    integration = read(integration_path)
    require(integration.get('version') == VERSION and integration.get('baselineVersion') == '3.6.4'
            and integration.get('status') == 'reviewed-for-candidate-build'
            and integration.get('oldCertificatePriority') is True and integration.get('workerWrapperOnly') is True
            and integration.get('training') == 0 and integration.get('newMotherDeals') == 0
            and integration.get('ddReferenceUsedForSelection') is False, 'Planner integration boundary absent')
    require(bool(integration.get('plannerSourceSHA256')) and all(current.get(name) == digest
            for name, digest in integration['plannerSourceSHA256'].items()), 'Reviewed planner hash mismatch')
    types_path, build_path = EVIDENCE / 'CHANGED_TYPECHECK.json', EVIDENCE / 'DESKTOP_BUILD.json'
    types, build = read(types_path), read(build_path)
    require(types.get('version') == VERSION and types.get('status') == 'passed'
            and types.get('fullProgramCheckRun') is False, 'No scoped typecheck receipt')
    require(all(current.get(name) == digest if name.startswith(('src/', 'public/')) else sha(ROOT / name) == digest
                for name, digest in types['sourceSHA256'].items()), 'Scoped typecheck stale')
    require(build.get('version') == VERSION and build.get('status') == 'passed', 'No candidate build receipt')
    require(build.get('changedTypecheckSHA256') == sha(types_path), 'Build/typecheck binding stale')
    require(types.get('plannerIntegrationSHA256') == sha(integration_path)
            and build.get('plannerIntegrationSHA256') == sha(integration_path), 'Integration/typecheck/build binding stale')
    require(build.get('sourceSHA256') == inventory(ROOT / 'src') and build.get('publicSHA256') == inventory(ROOT / 'public'),
            'Built source/public scope stale')
    require(build.get('distFiles') == inventory(ROOT / 'dist'), 'Built dist inventory stale')
    require(all(build.get('checks', {}).get(k) is True for k in ['sourceUnchanged', 'allPublicHashesEqual',
            'bundledPublicPlanner', 'bundledLongSuitPlanner', 'noNodeImportsInPlayWorker', 'versionInIndex']), 'Build check missing')
    for name, digest in inventory(ROOT / 'public').items():
        require(sha(ROOT / 'dist' / name[7:]) == digest, 'Built public/model differs: ' + name)
    report.update(changedTypecheckSHA256=sha(types_path), desktopBuildSHA256=sha(build_path),
                  distFiles=build['distFiles'], playWorker=build['playWorker'])
    if build_only:
        return report
    require((EVIDENCE / 'FINAL_ACCEPTANCE.json').is_file(), 'Candidate not accepted: FINAL_ACCEPTANCE.json is absent')
    freeze_path = EVIDENCE / 'FINAL_SOURCE_FREEZE.json'
    freeze = read(freeze_path)
    require(freeze.get('version') == VERSION and freeze.get('files') == payload(), 'Final candidate payload freeze stale')
    require(freeze.get('sourcePolicySHA256') == sha(policy_path) and freeze.get('desktopBuildSHA256') == sha(build_path),
            'Final candidate freeze receipts stale')
    acceptance_path = EVIDENCE / 'FINAL_ACCEPTANCE.json'
    acceptance = read(acceptance_path)
    require(acceptance.get('version') == VERSION and acceptance.get('accepted') is True, 'Candidate not accepted')
    require(acceptance.get('training') == 0 and acceptance.get('newMotherDeals') == 0
            and acceptance.get('ddReferenceUsedForSelection') is False, 'Acceptance boundary absent')
    require(all(acceptance.get('checks', {}).get(k) is True for k in REQUIRED_CHECKS), 'Required acceptance check missing')
    receipts = acceptance.get('receipts', {})
    for required in ['SOURCE_POLICY.json', 'PLANNER_INTEGRATION.json', 'CHANGED_TYPECHECK.json', 'DESKTOP_BUILD.json', 'FINAL_SOURCE_FREEZE.json']:
        name = (EVIDENCE / required).relative_to(ROOT).as_posix()
        require(receipts.get(name) == sha(EVIDENCE / required), 'Acceptance receipt missing: ' + required)
    require(len(receipts) >= 8, 'Need independent parity, paired comparison and browser receipts')
    for name, digest in receipts.items():
        require(sha(safe_receipt(name)) == digest, 'Acceptance receipt changed: ' + name)
    report.update(accepted=True, finalAcceptanceSHA256=sha(acceptance_path),
                  frozenPayload=freeze['files'], acceptedReceipts=receipts)
    return report


def seal_candidate():
    report = verify(build_only=True)
    target = EVIDENCE / 'FINAL_SOURCE_FREEZE.json'
    freeze = {'version': VERSION, 'accepted': False, 'scope': 'candidate payload freeze only',
              'sourcePolicySHA256': report['sourcePolicySHA256'], 'desktopBuildSHA256': report['desktopBuildSHA256'],
              'files': payload()}
    with target.open('x', encoding='utf-8') as handle:
        json.dump(freeze, handle, ensure_ascii=False, indent=2)
        handle.write('\n')
    return {'version': VERSION, 'accepted': False, 'freeze': str(target), 'sha256': sha(target), 'files': len(freeze['files'])}


def verify_archive(archive):
    archive = archive.resolve()
    prefix = 'BridgeLab-v3.6.5/'
    with ZipFile(archive) as package:
        require(package.testzip() is None, 'ZIP CRC failed')
        manifest_bytes = package.read(prefix + 'release-manifest.json')
        manifest = json.loads(manifest_bytes)
        require(manifest.get('version') == VERSION and manifest.get('accepted') is True, 'Wrong package manifest')
        expected = {prefix + row['path'] for row in manifest['files']} | {prefix + 'release-manifest.json'}
        require(set(package.namelist()) == expected and len(package.namelist()) == len(expected), 'ZIP inventory mismatch')
        for row in manifest['files']:
            name = row['path']
            require(not name.startswith('/') and '\\' not in name and '..' not in Path(name).parts, 'Unsafe ZIP payload path')
            data = package.read(prefix + name)
            require(len(data) == row['bytes'] and hashlib.sha256(data).hexdigest() == row['sha256'], 'ZIP hash/size mismatch: ' + name)
        acceptance_name = 'artifacts/v365-long-suit-entry/FINAL_ACCEPTANCE.json'
        acceptance_data = package.read(prefix + acceptance_name)
        acceptance = json.loads(acceptance_data)
        require(hashlib.sha256(acceptance_data).hexdigest() == manifest['finalAcceptanceSHA256'], 'ZIP acceptance hash mismatch')
        require(acceptance.get('version') == VERSION and acceptance.get('accepted') is True, 'ZIP acceptance absent')
        require(all(acceptance.get('checks', {}).get(k) is True for k in REQUIRED_CHECKS), 'ZIP acceptance checks absent')
        require(acceptance.get('training') == 0 and acceptance.get('newMotherDeals') == 0
                and acceptance.get('ddReferenceUsedForSelection') is False, 'ZIP acceptance boundary absent')
        manifest_hashes = {row['path']: row['sha256'] for row in manifest['files']}
        for name, digest in acceptance.get('receipts', {}).items():
            require(manifest_hashes.get(name) == digest, 'ZIP accepted receipt binding absent: ' + name)
    digest = sha(archive)
    sidecar = archive.with_suffix('.sha256')
    require(sidecar.read_text(encoding='utf-8').strip() == digest + '  ' + archive.name, 'ZIP sidecar mismatch')
    return {'version': VERSION, 'scope': 'archive-integrity-only; no games or builds run', 'archive': str(archive),
            'sha256': digest, 'bytes': archive.stat().st_size, 'crcVerified': True,
            'allFileHashesVerified': True, 'files': len(manifest['files'])}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--source-only', action='store_true')
    mode.add_argument('--build-only', action='store_true')
    mode.add_argument('--seal-candidate', action='store_true')
    mode.add_argument('--archive', type=Path)
    args = parser.parse_args()
    result = verify_archive(args.archive) if args.archive else seal_candidate() if args.seal_candidate else verify(args.source_only, args.build_only)
    print(json.dumps(result, ensure_ascii=False, indent=2))
