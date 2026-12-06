"""Read-only scoped release guard; never runs games, training or builds."""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'artifacts/v360-fsf-course-display-20261110'
BASE = ROOT.parent / 'v3.5.0-desktop'
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
read = lambda p: json.loads(p.read_text(encoding='utf-8-sig'))

def require(value, message):
    if not value:
        raise RuntimeError(message)

def hashes(folder, relative_to):
    return {p.relative_to(relative_to).as_posix(): sha(p)
            for p in folder.rglob('*') if p.is_file()}

def verify(source_only=False):
    baseline = read(EVIDENCE / 'BASELINE.json')
    original = baseline['files']
    require(baseline['version'] == '3.6.0' and baseline['baseVersion'] == '3.5.0', 'Wrong baseline')
    require(len(original) == 149, 'Unexpected baseline file count')
    require({**hashes(BASE / 'src', BASE), **hashes(BASE / 'public', BASE)} == original, 'Original source changed')
    require(sha(BASE / 'release/BridgeLab-v3.5.0-desktop.zip') == baseline['desktopPackageSHA256'], 'Original ZIP changed')
    require(sha(ROOT.parent / 'v3.5.0-mobile/release/BridgeLab-v3.5.0-mobile-android.apk') == baseline['mobilePackageSHA256'], 'Original APK changed')
    current = {**hashes(ROOT / 'src', ROOT), **hashes(ROOT / 'public', ROOT)}
    require(set(original).issubset(current), 'Baseline source/public paths deleted')
    changed = sorted(p for p, digest in current.items() if original.get(p) != digest)
    policy = read(EVIDENCE / 'REVIEWED_SOURCE_SCOPE.json')
    require(changed == sorted(policy['allowedChangedSourceFiles']), 'Unexpected production edit')
    # The stable mixed Natural implementation, playing engine, course, core,
    # controllers, LAN transport and both weight sets must remain byte identical.
    for name in current:
        if name.startswith(('src/ai/natural-v329/', 'src/tutorial/', 'src/core/', 'src/controller/',
                            'src/online/', 'src/analysis/', 'public/')):
            require(current[name] == original.get(name), 'Protected source/model changed: ' + name)
    css = 'src/ui/TutorialPage.module.css'
    require((ROOT / css).read_text(encoding='utf-8') == (BASE / css).read_text(encoding='utf-8').replace('.page button', '.page button:not([data-card])'), 'CSS fix scope changed')
    app = 'src/ui/App.tsx'
    require((ROOT / app).read_text(encoding='utf-8') == (BASE / app).read_text(encoding='utf-8').replace('v3.5.0', 'v3.6.0'), 'Unexpected App change')
    require(read(ROOT / 'package.json')['version'] == '3.6.0', 'Wrong version')
    require((ROOT / '启动BridgeLab-v3.6.0.cmd').is_file(), 'Missing launcher')
    report = dict(version='3.6.0', baselineVersion='3.5.0', baselineFilesVerified=149,
                  changedSourceFiles=changed, sourceSHA256=current, lessonContentUnchanged=True,
                  playingEngineAndModelsUnchanged=True, frozenNaturalImplementationUnchanged=True,
                  baselinePackagesPreserved=True)
    if source_only:
        return report
    freeze = read(EVIDENCE / 'FINAL_SOURCE_FREEZE.json')
    require(freeze.get('version') == '3.6.0' and freeze.get('files') == current, 'Source freeze stale')
    require(freeze['distFiles'] == hashes(ROOT / 'dist', ROOT / 'dist'), 'Dist freeze stale')
    for name, digest in current.items():
        if name.startswith('public/'):
            require(freeze['distFiles'].get(name[7:]) == digest, 'Dist public file changed')
    require('3.6.0' in (ROOT / 'dist/index.html').read_text(encoding='utf-8'), 'Dist version wrong')
    acceptance = read(EVIDENCE / 'FINAL_ACCEPTANCE.json')
    require(acceptance.get('version') == '3.6.0' and acceptance.get('accepted') is True, 'No acceptance')
    require(acceptance.get('training') == 0 and acceptance.get('newMotherDeals') == 0, 'Boundary missing')
    require(acceptance.get('lessonContentUnchanged') is True, 'Course scope missing')
    required = ['naturalFSF', 'actualModelAndLan', 'forcingContinuation', 'unchangedSystemRegression',
                'cardStyleStates', 'normalTable', 'changedTypecheck', 'desktopBuild', 'mobileAssets']
    require(all(acceptance.get('checks', {}).get(k) is True for k in required), 'Quality check absent')
    receipts = acceptance.get('receipts', {})
    require(receipts.get('FINAL_SOURCE_FREEZE.json') == sha(EVIDENCE / 'FINAL_SOURCE_FREEZE.json'), 'No sealed source receipt')
    require(len(receipts) >= 7, 'Too few quality receipts')
    for name, digest in receipts.items():
        path = (EVIDENCE / name).resolve()
        require(path.is_relative_to(EVIDENCE.resolve()), 'Receipt escapes evidence root')
        require(path.name not in {'FINAL_ACCEPTANCE.json', 'FINAL_DELIVERY.json'}, 'Circular receipt')
        require(sha(path) == digest, 'Receipt changed: ' + name)
    report.update(finalAcceptanceSHA256=sha(EVIDENCE / 'FINAL_ACCEPTANCE.json'), distFiles=freeze['distFiles'])
    return report

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-only', action='store_true')
    print(json.dumps(verify(parser.parse_args().source_only), ensure_ascii=False, indent=2))
