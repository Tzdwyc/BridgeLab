"""Read-only scoped release guard; never runs games, training or builds."""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / 'artifacts/v362-feedback-cashing-20261111'
BASE = ROOT.parent / 'v3.6.1-desktop'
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
    require(baseline['version'] == '3.6.2' and baseline['baseVersion'] == '3.6.1', 'Wrong baseline')
    require(len(original) == 151, 'Unexpected baseline file count')
    require({**hashes(BASE / 'src', BASE), **hashes(BASE / 'public', BASE)} == original, 'Original source changed')
    require(sha(BASE / 'release/BridgeLab-v3.6.1-desktop.zip') == baseline['desktopPackageSHA256'], 'Original ZIP changed')
    require(sha(ROOT.parent / 'v3.6.1-mobile/release/BridgeLab-v3.6.1-mobile-android.apk') == baseline['mobilePackageSHA256'], 'Original APK changed')
    current = {**hashes(ROOT / 'src', ROOT), **hashes(ROOT / 'public', ROOT)}
    require(set(original).issubset(current), 'Baseline source/public paths deleted')
    changed = sorted(p for p, digest in current.items() if original.get(p) != digest)
    policy = read(EVIDENCE / 'REVIEWED_SOURCE_SCOPE_002.json')
    require(changed == sorted(policy['allowedChangedSourceFiles']), 'Unexpected production edit')
    # The stable mixed Natural implementation, playing engine, course, core
    # and both weight sets must remain byte identical. Controller/LAN edits
    # are limited to the explicitly reviewed feedback instrumentation.
    for name in current:
        if name.startswith(('src/ai/', 'src/tutorial/', 'src/core/', 'public/')):
            require(current[name] == original.get(name), 'Protected source/model changed: ' + name)
    css = 'src/ui/TutorialPage.module.css'
    require((ROOT / css).read_bytes() == (BASE / css).read_bytes(), 'Course CSS changed')
    app = 'src/ui/App.tsx'
    require('v3.6.2' in (ROOT / app).read_text(encoding='utf-8'), 'Wrong visible version')
    require(read(ROOT / 'package.json')['version'] == '3.6.2', 'Wrong version')
    require((ROOT / '启动BridgeLab-v3.6.2.cmd').is_file(), 'Missing launcher')
    report = dict(version='3.6.2', baselineVersion='3.6.1', baselineFilesVerified=151,
                  changedSourceFiles=changed, sourceSHA256=current, lessonContentUnchanged=True,
                  playingEngineAndModelsUnchanged=True, frozenNaturalImplementationUnchanged=True,
                  baselinePackagesPreserved=True)
    if source_only:
        return report
    freeze = read(EVIDENCE / 'FINAL_SOURCE_FREEZE_002.json')
    require(freeze.get('version') == '3.6.2' and freeze.get('files') == current, 'Source freeze stale')
    require(freeze['distFiles'] == hashes(ROOT / 'dist', ROOT / 'dist'), 'Dist freeze stale')
    for name, digest in current.items():
        if name.startswith('public/'):
            require(freeze['distFiles'].get(name[7:]) == digest, 'Dist public file changed')
    require('3.6.2' in (ROOT / 'dist/index.html').read_text(encoding='utf-8'), 'Dist version wrong')
    acceptance = read(EVIDENCE / 'FINAL_ACCEPTANCE_002.json')
    require(acceptance.get('version') == '3.6.2' and acceptance.get('accepted') is True, 'No acceptance')
    require(acceptance.get('training') == 0 and acceptance.get('newMotherDeals') == 0, 'Boundary missing')
    require(acceptance.get('lessonContentUnchanged') is True, 'Course scope missing')
    required = ['feedbackProvenance', 'feedbackReplay', 'lanPrivacy', 'boundedStorage',
                'unchangedAI', 'defenseStopRule', 'actualBrowserFeedback', 'changedTypecheck', 'desktopBuild', 'mobileAssets']
    require(all(acceptance.get('checks', {}).get(k) is True for k in required), 'Quality check absent')
    receipts = acceptance.get('receipts', {})
    require(receipts.get('FINAL_SOURCE_FREEZE_002.json') == sha(EVIDENCE / 'FINAL_SOURCE_FREEZE_002.json'), 'No sealed source receipt')
    require(len(receipts) >= 7, 'Too few quality receipts')
    for name, digest in receipts.items():
        path = (EVIDENCE / name).resolve()
        require(path.is_relative_to(EVIDENCE.resolve()), 'Receipt escapes evidence root')
        require(path.name not in {'FINAL_ACCEPTANCE_002.json', 'FINAL_DELIVERY_002.json'}, 'Circular receipt')
        require(sha(path) == digest, 'Receipt changed: ' + name)
    report.update(finalAcceptanceSHA256=sha(EVIDENCE / 'FINAL_ACCEPTANCE_002.json'), distFiles=freeze['distFiles'])
    return report

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-only', action='store_true')
    print(json.dumps(verify(parser.parse_args().source_only), ensure_ascii=False, indent=2))
