"""Read-only v3.5.0 delivery gate. Does not build, test, train or solve DDS."""
import argparse
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'artifacts/v350-tutorial-signals-20261110'
BASE = ROOT.parent / 'v3.4.0-desktop'
EXISTING_ALLOWED = {'src/ui/App.tsx', 'src/ui/App.module.css', 'src/ui/MatchPages.tsx'}
NEW_UI = {'src/ui/TutorialPage.tsx', 'src/ui/TutorialPage.module.css', 'src/ui/TutorialBoundary.tsx'}
CHECKS = ['tutorialTests', 'courseReview', 'signalsDisposition', 'changedTypecheck',
          'desktopBuild', 'desktopUI', 'mobileAssets']


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def safe(root, name):
    require(isinstance(name, str), 'Expected relative file path')
    path = (root / name.replace('\\', '/')).resolve()
    require(path.is_relative_to(root.resolve()), f'Path escapes root: {name}')
    return path


def hashes(folder, relative_to):
    return {p.relative_to(relative_to).as_posix(): sha(p)
            for p in folder.rglob('*') if p.is_file()}


def verify(source_only=False):
    baseline = read(EVIDENCE / 'BASELINE.json')
    require(baseline.get('version') == '3.5.0' and baseline.get('baseVersion') == '3.4.0', 'Wrong baseline version')
    original = baseline['files']
    require(len(original) == 138, 'Expected sealed 138-file v340 source/public baseline')
    require({**hashes(BASE / 'src', BASE), **hashes(BASE / 'public', BASE)} == original,
            'Preserved v340 source/public tree changed')
    require(sha(BASE / 'release/BridgeLab-v3.4.0-desktop.zip') == baseline['desktopPackageSHA256'], 'Preserved v340 ZIP changed')
    require(sha(ROOT.parent / 'v3.4.0-mobile/release/BridgeLab-v3.4.0-mobile-android.apk') == baseline['mobilePackageSHA256'], 'Preserved v340 APK changed')
    current = {**hashes(ROOT / 'src', ROOT), **hashes(ROOT / 'public', ROOT)}
    require(set(original) <= set(current), 'Baseline source/public file removed')
    changed = sorted(p for p, digest in current.items() if original.get(p) != digest)
    for name in changed:
        allowed = name in EXISTING_ALLOWED if name in original else (name in NEW_UI or name.startswith('src/tutorial/'))
        require(allowed, f'Out-of-scope source/public change: {name}')
    for name, digest in original.items():
        if name not in EXISTING_ALLOWED:
            require(current[name] == digest, f'Frozen runtime/rules/model changed: {name}')
    require(read(ROOT / 'package.json')['version'] == '3.5.0', 'Wrong package version')
    require((ROOT / '启动BridgeLab-v3.5.0.cmd').is_file(), 'Missing versioned desktop launcher')
    report = {'version': '3.5.0', 'baselineVersion': '3.4.0', 'baselineFilesVerified': 138,
              'changedSourceFiles': changed, 'sourceSHA256': current,
              'aiControllerOnlineCoreAndModelsUnchanged': True, 'baselinePackagesPreserved': True,
              'verificationMode': 'source-only' if source_only else 'release'}
    if source_only:
        return report
    seal = read(EVIDENCE / 'FINAL_SOURCE_FREEZE.json')
    require(seal.get('version') == '3.5.0' and seal.get('files') == current, 'Final source freeze missing or stale')
    acceptance = read(EVIDENCE / 'FINAL_ACCEPTANCE.json')
    require(acceptance.get('version') == '3.5.0' and acceptance.get('accepted') is True, 'Final acceptance not approved')
    require(acceptance.get('training') == 0 and acceptance.get('newMotherDeals') == 0, 'Research boundary missing')
    require(acceptance.get('teachingPracticeBoards') == 40, 'Expected 40 teaching practice board instances')
    require(acceptance.get('signalsAdopted') is False and acceptance.get('signals96Run') is False,
            'Signals must remain unadopted; no old96 run authorized by this result')
    require(acceptance.get('aiRuntimeUnchanged') is True, 'Unchanged AI runtime declaration missing')
    require(all(acceptance.get('checks', {}).get(key) is True for key in CHECKS), 'Required quality check missing')
    require(not ({'archive', 'archiveSHA256', 'zipSHA256', 'desktopPackageSHA256', 'FINAL_DELIVERY.json'} & set(acceptance)),
            'Acceptance must precede and exclude package/output hashes')
    receipts = acceptance.get('receipts', {})
    require(receipts.get('FINAL_SOURCE_FREEZE.json') == sha(EVIDENCE / 'FINAL_SOURCE_FREEZE.json'), 'Acceptance must seal source freeze')
    require(len(receipts) >= 7, 'Attach source freeze and actual quality receipts')
    for name, digest in receipts.items():
        require(Path(name).name not in {'FINAL_ACCEPTANCE.json', 'FINAL_DELIVERY.json'}, 'Circular acceptance receipt')
        require(sha(safe(EVIDENCE, name)) == digest, f'Quality receipt changed: {name}')
    index = (ROOT / 'dist/index.html').read_text(encoding='utf-8')
    require('3.5.0' in index, 'Wrong dist version')
    assets = re.findall(r'assets/(index-[\w-]+\.(?:js|css))', index)
    require(any(p.endswith('.js') for p in assets) and any(p.endswith('.css') for p in assets), 'Missing main bundle/style')
    dist = hashes(ROOT / 'dist', ROOT / 'dist')
    require(seal.get('distFiles') == dist, 'Dist differs from final source freeze')
    for name, digest in current.items():
        if name.startswith('public/'):
            require(dist.get(name[7:]) == digest, f'Dist public asset differs: {name}')
    bundle_time = min((ROOT / 'dist/assets' / name).stat().st_mtime for name in assets)
    require(all((ROOT / name).stat().st_mtime <= bundle_time for name in changed), 'Dist older than changed source')
    report.update(finalAcceptanceSHA256=sha(EVIDENCE / 'FINAL_ACCEPTANCE.json'), distFiles=dist)
    return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-only', action='store_true', help='Preservation/scope only; no release acceptance claim')
    print(json.dumps(verify(parser.parse_args().source_only), ensure_ascii=False, indent=2))
