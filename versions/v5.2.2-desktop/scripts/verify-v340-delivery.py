"""Read-only v3.4.0 release gate. Never builds, tests, solves DDS or edits evidence."""
import argparse
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'artifacts/v340-sequential-20261110'
BASE = ROOT.parent / 'v3.3.3-desktop'
FREEZES = ['phase1/SOURCE_FREEZE.json', 'phase1/SOURCE_FREEZE_002.json',
           'phase1/SOURCE_FREEZE_003.json', 'phase2/SOURCE_FREEZE.json']
# Exact paths only. Frozen Natural, core and public assets cannot be exempted.
PHASE4 = {
    'src/ai/defensive-attitude.ts', 'src/controller/carding-context.ts',
    'src/ai/observation.ts', 'src/ai/playing.ts',
    'src/ai/play-advisor-core.ts', 'src/ai/play-advisor-types.ts',
    'src/controller/robot.ts', 'src/controller/store.ts',
    'src/online/room.ts', 'src/ui/App.tsx',
}
# Phase 2 froze these at its own checkpoint. Ordered, authorized phase 4
# adds optional carding context; old evidence remains immutable and readable.
PHASE4_SUPERSEDES = {'src/ai/observation.ts', 'src/ai/playing.ts'}

CHECKS = ['phase1AsyncRuntime', 'phase2OpeningContract', 'phase3Rejected',
          'phase4Carding', 'changedTypecheck', 'desktopBuild', 'desktopUI']

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))

def safe(root, name):
    require(isinstance(name, str), 'Expected a relative file name')
    path = (root / name.replace('\\', '/')).resolve()
    require(path.is_relative_to(root.resolve()), f'Path escapes root: {name}')
    return path

def tree():
    return {p.relative_to(ROOT).as_posix(): sha(p)
            for folder in ['src', 'public'] for p in (ROOT / folder).rglob('*') if p.is_file()}

def verify(source_only=False):
    baseline = read(EVIDENCE / 'BASELINE.json')
    require(len(baseline['files']) == 135, 'Expected the sealed 135-file v333 baseline')
    for name, digest in baseline['files'].items():
        require(sha(safe(BASE, name)) == digest, f'Preserved v333 changed: {name}')
    require(sha(BASE / 'release/BridgeLab-v3.3.3-desktop.zip') == baseline['desktopPackageSHA256'], 'Preserved v333 ZIP changed')
    require(sha(ROOT.parent / 'v3.3.3-mobile/release/BridgeLab-v3.3.3-mobile-android.apk') == baseline['mobilePackageSHA256'], 'Preserved v333 APK changed')
    current = tree()
    require(set(baseline['files']) <= set(current), 'Baseline source/public file removed')
    allowed = {'src/ui/App.tsx'}  # Version display, plus one system-card row only.
    protected = {}
    for name in FREEZES:
        freeze = read(EVIDENCE / name)
        for row in freeze['files']:
            path = row['file'].replace('\\', '/')
            if path.startswith('src/'):
                allowed.add(path)
            if row.get('baseSHA256') is not None and path in baseline['files']:
                require(row['baseSHA256'] == baseline['files'][path], f'Freeze baseline mismatch: {path}')
        for row in freeze.get('protectedSources', []):
            path = row['file'].replace('\\', '/')
            require(path not in protected or protected[path] == row['sha256'], f'Conflicting protected freeze: {path}')
            protected[path] = row['sha256']
    allowed |= PHASE4
    changed = sorted(name for name, digest in current.items() if baseline['files'].get(name) != digest)
    require(set(changed) <= allowed, f'Out-of-scope source changes: {sorted(set(changed) - allowed)}')
    for name, digest in baseline['files'].items():
        if name.startswith(('src/ai/natural-v329/', 'src/core/', 'public/')) or name not in allowed:
            require(current[name] == digest, f'Frozen source/rule/model changed: {name}')
    for name, digest in protected.items():
        require(digest == baseline['files'].get(name), f'Historical protected baseline mismatch: {name}')
        if name not in PHASE4_SUPERSEDES:
            require(current.get(name) == digest, f'Protected freeze changed: {name}')
    require(read(ROOT / 'package.json')['version'] == '3.4.0', 'Wrong package version')
    report = {'version': '3.4.0', 'baselineVersion': '3.3.3', 'baselineFilesVerified': 135,
              'changedSourceFiles': changed, 'sourceSHA256': current,
              'protectedNaturalCoreModelsAndOtherRulesUnchanged': True,
              'phase4SupersededCheckpointProtections': sorted(PHASE4_SUPERSEDES),
              'baselinePackagesPreserved': True, 'verificationMode': 'source-only' if source_only else 'release'}
    if source_only:
        return report
    seal = read(EVIDENCE / 'FINAL_SOURCE_FREEZE.json')
    require(seal.get('version') == '3.4.0' and seal.get('files') == current, 'Final source freeze missing or stale')
    acceptance = read(EVIDENCE / 'FINAL_ACCEPTANCE.json')
    require(acceptance.get('version') == '3.4.0' and acceptance.get('accepted') is True, 'Final acceptance is not approved')
    require(acceptance.get('training') == 0 and acceptance.get('newMotherDeals') == 0, 'Training/deal boundary missing')
    require(acceptance.get('conditionalPolicyDeployed') is False, 'Rejected policy must remain undeployed')
    require(acceptance.get('phase4SupersededProtectedSources') == sorted(PHASE4_SUPERSEDES), 'Explicit phase4 protection override list missing or overbroad')
    require(all(acceptance.get('checks', {}).get(key) is True for key in CHECKS), 'Required quality check missing')
    receipts = acceptance.get('receipts', {})
    require(receipts.get('FINAL_SOURCE_FREEZE.json') == sha(EVIDENCE / 'FINAL_SOURCE_FREEZE.json'), 'Acceptance must seal final source freeze')
    require(len(receipts) >= 8, 'Attach source freeze and actual quality receipts')
    for name, digest in receipts.items():
        require(name not in {'FINAL_ACCEPTANCE.json', 'FINAL_DELIVERY.json'}, 'Circular acceptance receipt')
        require(sha(safe(EVIDENCE, name)) == digest, f'Quality receipt changed: {name}')
    index = (ROOT / 'dist/index.html').read_text(encoding='utf-8')
    require('3.4.0' in index, 'Wrong dist version')
    assets = re.findall(r'assets/(index-[\w-]+\.(?:js|css))', index)
    require(any(p.endswith('.js') for p in assets) and any(p.endswith('.css') for p in assets), 'Missing main bundle/style')
    dist = {p.relative_to(ROOT / 'dist').as_posix(): sha(p) for p in (ROOT / 'dist').rglob('*') if p.is_file()}
    require(seal.get('distFiles') == dist, 'Built dist differs from final source freeze')
    for name, digest in current.items():
        if name.startswith('public/'):
            require(dist.get(name[7:]) == digest, f'Dist public asset differs: {name}')
    bundle_time = min((ROOT / 'dist/assets' / name).stat().st_mtime for name in assets)
    require(all((ROOT / name).stat().st_mtime <= bundle_time for name in changed), 'Dist older than source')
    report.update(finalAcceptanceSHA256=sha(EVIDENCE / 'FINAL_ACCEPTANCE.json'), distFiles=dist)
    return report

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-only', action='store_true', help='Only preservation/scope; does not claim release acceptance')
    args = parser.parse_args()
    print(json.dumps(verify(args.source_only), ensure_ascii=False, indent=2))
