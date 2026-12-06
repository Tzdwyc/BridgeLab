"""Verify the UI-only table release against the preserved official v3.3.0."""
import hashlib
import json
import re
from pathlib import Path

root = Path(__file__).resolve().parents[1]
base = root.parent / 'v3.3.0-desktop'
evidence = root / 'artifacts/v333-table-layout-20261110'
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
baseline = json.loads((evidence / 'BASELINE.json').read_text(encoding='utf-8'))
current = {p.relative_to(root).as_posix(): sha(p) for folder in ['src', 'public'] for p in (root / folder).rglob('*') if p.is_file()}
assert all(sha(base / name) == digest for name, digest in baseline['files'].items()), 'Preserved baseline changed'
assert set(baseline['files']) <= set(current), 'Source files removed'
changed = sorted(name for name, digest in current.items() if baseline['files'].get(name) != digest)
allowed = {
    'src/ui/TableSurface.tsx', 'src/ui/TableSurface.module.css', 'src/ui/App.tsx',
    'src/ui/LanRoomPage.tsx', 'src/ui/useTrickPause.ts', 'src/controller/trick-pause.ts',
    'src/controller/store.ts', 'src/online/room.ts', 'src/online/protocol.ts',
}
assert set(changed) <= allowed, f'Out-of-scope source changes: {set(changed) - allowed}'
assert all(current[name] == digest for name, digest in baseline['files'].items() if name.startswith(('src/ai/', 'src/core/', 'public/'))), 'Bidding/play logic or assets changed'
assert sha(base / 'release/BridgeLab-v3.3.0-desktop.zip') == baseline['desktopPackageSHA256']
assert sha(root.parent / 'v3.3.0-mobile/release/BridgeLab-v3.3.0-mobile-android.apk') == baseline['mobilePackageSHA256']
assert json.loads((root / 'package.json').read_text())['version'] == '3.3.3'
index = (root / 'dist/index.html').read_text(encoding='utf-8')
bundle = re.search(r'assets/(index-[\w-]+\.js)', index).group(1)
css = re.search(r'assets/(index-[\w-]+\.css)', index).group(1)
assert '3.3.3' in index
assert all((root / name).stat().st_mtime <= (root / 'dist/assets' / bundle).stat().st_mtime for name in changed), 'Dist is older than source edits'
assert all(sha(p) == sha(root / 'dist' / p.relative_to(root / 'public')) for p in (root / 'public').rglob('*') if p.is_file())
report = {
    'version': '3.3.3', 'baselineVersion': '3.3.0', 'changedSourceFiles': changed,
    'sourceSHA256': {name: current[name] for name in changed}, 'mainBundle': bundle,
    'mainBundleSHA256': sha(root / 'dist/assets' / bundle), 'stylesheet': css,
    'stylesheetSHA256': sha(root / 'dist/assets' / css),
    'baselineSourceAndPackagesPreserved': True, 'allAICoreAndPublicAssetsUnchanged': True,
    'biddingUnchanged': True, 'playCardSelectionUnchanged': True, 'training': 0,
    'newMotherDeals': 0, 'scope': 'Compass table layout and one-second completed-trick presentation/pacing only',
}
(evidence / 'DELIVERY_VERIFICATION.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print(json.dumps(report, ensure_ascii=False))
