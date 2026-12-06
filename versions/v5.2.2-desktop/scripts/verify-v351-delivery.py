"""Read-only v3.5.1 delivery gate. Does not build, test, train or solve DDS."""
import argparse
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'artifacts/v351-course-card-display-20261110'
BASE = ROOT.parent / 'v3.5.0-desktop'
EXISTING_ALLOWED = {'src/ui/App.tsx', 'src/ui/TutorialPage.module.css'}
CHECKS = ['visualRegression', 'cardStyleStates', 'normalTable', 'changedTypecheck',
          'desktopBuild', 'mobileAssets']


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
    require(baseline.get('version') == '3.5.1' and baseline.get('baseVersion') == '3.5.0', 'Wrong baseline version')
    original = baseline['files']
    require(len(original) == 149, 'Expected sealed 149-file v350 source/public baseline')
    require({**hashes(BASE / 'src', BASE), **hashes(BASE / 'public', BASE)} == original,
            'Preserved v350 source/public tree changed')
    require(sha(BASE / 'release/BridgeLab-v3.5.0-desktop.zip') == baseline['desktopPackageSHA256'], 'Preserved v350 ZIP changed')
    require(sha(ROOT.parent / 'v3.5.0-mobile/release/BridgeLab-v3.5.0-mobile-android.apk') == baseline['mobilePackageSHA256'], 'Preserved v350 APK changed')
    current = {**hashes(ROOT / 'src', ROOT), **hashes(ROOT / 'public', ROOT)}
    require(set(original) == set(current), 'Source/public tree must remain exactly the sealed 149 files')
    changed = sorted(p for p, digest in current.items() if original[p] != digest)
    require(set(changed) == EXISTING_ALLOWED, f'Expected only CSS isolation and visible version changes: {changed}')
    for name, digest in original.items():
        if name not in EXISTING_ALLOWED:
            require(current[name] == digest, f'Frozen runtime/rules/lesson/model changed: {name}')
    css_name = 'src/ui/TutorialPage.module.css'
    expected_css = (BASE / css_name).read_text(encoding='utf-8').replace('.page button', '.page button:not([data-card])')
    require((BASE / css_name).read_text(encoding='utf-8').count('.page button') == 4, 'Expected four baseline generic button selectors')
    require((ROOT / css_name).read_text(encoding='utf-8') == expected_css, 'CSS must only isolate the four generic button selectors')
    app_name = 'src/ui/App.tsx'
    baseline_app = (BASE / app_name).read_text(encoding='utf-8')
    require(baseline_app.count('v3.5.0') == 1, 'Expected one baseline visible version label')
    require((ROOT / app_name).read_text(encoding='utf-8') == baseline_app.replace('v3.5.0', 'v3.5.1'),
            'App.tsx must only update the visible version label')
    require(read(ROOT / 'package.json')['version'] == '3.5.1', 'Wrong package version')
    require((ROOT / '启动BridgeLab-v3.5.1.cmd').is_file(), 'Missing versioned desktop launcher')
    report = {'version': '3.5.1', 'baselineVersion': '3.5.0', 'baselineFilesVerified': 149,
              'changedSourceFiles': changed, 'sourceSHA256': current,
              'aiControllerOnlineCoreAndModelsUnchanged': True, 'lessonContentUnchanged': True, 'baselinePackagesPreserved': True,
              'verificationMode': 'source-only' if source_only else 'release'}
    if source_only:
        return report
    seal = read(EVIDENCE / 'FINAL_SOURCE_FREEZE.json')
    require(seal.get('version') == '3.5.1' and seal.get('files') == current, 'Final source freeze missing or stale')
    acceptance = read(EVIDENCE / 'FINAL_ACCEPTANCE.json')
    require(acceptance.get('version') == '3.5.1' and acceptance.get('accepted') is True, 'Final acceptance not approved')
    require(acceptance.get('training') == 0 and acceptance.get('newMotherDeals') == 0, 'Research boundary missing')
    require(acceptance.get('lessonContentUnchanged') is True, 'Unchanged lesson content declaration missing')
    require(acceptance.get('aiRuntimeUnchanged') is True, 'Unchanged AI runtime declaration missing')
    require(all(acceptance.get('checks', {}).get(key) is True for key in CHECKS), 'Required quality check missing')
    require(not ({'archive', 'archiveSHA256', 'zipSHA256', 'desktopPackageSHA256', 'FINAL_DELIVERY.json'} & set(acceptance)),
            'Acceptance must precede and exclude package/output hashes')
    receipts = acceptance.get('receipts', {})
    require(receipts.get('FINAL_SOURCE_FREEZE.json') == sha(EVIDENCE / 'FINAL_SOURCE_FREEZE.json'), 'Acceptance must seal source freeze')
    require(len(receipts) >= 6, 'Attach source freeze and actual quality receipts')
    for name, digest in receipts.items():
        require(Path(name).name not in {'FINAL_ACCEPTANCE.json', 'FINAL_DELIVERY.json'}, 'Circular acceptance receipt')
        require(sha(safe(EVIDENCE, name)) == digest, f'Quality receipt changed: {name}')
    index = (ROOT / 'dist/index.html').read_text(encoding='utf-8')
    require('3.5.1' in index, 'Wrong dist version')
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
