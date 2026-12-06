"""Stage the approved desktop web files and verify their exact APK counterparts."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
import zipfile

MOBILE = Path(__file__).resolve().parents[1]
REPO = MOBILE.parents[1]
DIST = REPO / 'versions/v5.2.2-desktop/dist'
EVIDENCE = REPO / 'artifacts/v522-qwen'
READY = EVIDENCE / 'WEB-READY.json'
WWW = MOBILE / 'assets/www'
MANIFEST = 'mobile-build.json'
STYLESHEET = 'mobile.css'
PREFIX = 'assets/flutter_assets/assets/www/'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def inventory(root):
    return {
        path.relative_to(root).as_posix(): digest(path)
        for path in sorted(root.rglob('*')) if path.is_file()
    }


def write_json(path, document):
    with path.open('x', encoding='utf-8') as stream:
        json.dump(document, stream, indent=2, ensure_ascii=False)
        stream.write('\n')


def require(condition, message):
    if not condition:
        raise ValueError(message)


def approved_files():
    ready = json.loads(READY.read_text(encoding='utf-8-sig'))
    require(ready.get('version') == '5.2.2', 'Desktop evidence is for a different version')
    hashes = ready.get('fileHashes')
    require(isinstance(hashes, dict) and hashes, 'Desktop evidence has no file hashes')
    hashes = {name: sha.lower() for name, sha in hashes.items()}
    main = ready.get('mainBundle')
    require(isinstance(main, str), 'Desktop evidence has no main bundle')
    require(re.fullmatch(r'assets/index-[\w-]+\.js', main), f'Unexpected main bundle: {main}')
    require(hashes.get(main) == ready.get('mainSHA256', '').lower(),
            'Desktop evidence disagrees on the main bundle hash')
    require(inventory(DIST) == hashes, 'Desktop artifact hashes disagree with WEB-READY.json')
    return main, hashes


def expected_web():
    main, files = approved_files()
    require(STYLESHEET not in files and MANIFEST not in files, 'Desktop contains reserved Android files')
    index = (DIST / 'index.html').read_bytes()
    require(index.count(b'</head>') == 1 and main.encode() in index, 'Desktop index does not identify the main bundle')
    mobile_index = index.replace(b'</head>', b'  <link rel="stylesheet" href="./mobile.css"></head>')
    metadata = {
        'desktopVersion': '5.2.2', 'desktopMainBundle': Path(main).name,
        'desktopDistFiles': [
            {'path': name, 'sha256': sha, 'bytes': (DIST / name).stat().st_size}
            for name, sha in sorted(files.items())
        ],
    }
    manifest = (json.dumps(metadata, ensure_ascii=False, indent=2) + '\n').encode()
    css = MOBILE / 'mobile-overrides' / STYLESHEET
    expected = {**files, 'index.html': hashlib.sha256(mobile_index).hexdigest(),
                STYLESHEET: digest(css), MANIFEST: hashlib.sha256(manifest).hexdigest()}
    return main, expected, mobile_index, manifest, css


def stage():
    _, expected, mobile_index, manifest, css = expected_web()
    if not WWW.exists():
        WWW.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(prefix='v522-web-', dir=WWW.parent) as work:
            pending = Path(work) / WWW.name
            shutil.copytree(DIST, pending)
            (pending / 'index.html').write_bytes(mobile_index)
            (pending / MANIFEST).write_bytes(manifest)
            shutil.copyfile(css, pending / STYLESHEET)
            require(inventory(pending) == expected, 'Staged Android assets differ from the approved build')
            pending.rename(WWW)
    require(inventory(WWW) == expected, 'Existing Android assets differ from the approved desktop build')
    print(f'Staged {len(expected)} verified Android web files')


def verify(apk, signing):
    main, expected, *_ = expected_web()
    with zipfile.ZipFile(apk) as archive:
        names = [name.removeprefix(PREFIX) for name in archive.namelist()
                 if name.startswith(PREFIX) and not name.endswith('/')]
        require(len(names) == len(set(names)) and set(names) == set(expected), 'APK web file inventory differs')
        for name in names:
            actual = hashlib.sha256(archive.read(PREFIX + name)).hexdigest()
            require(actual == expected[name], f'APK web file differs: {name}')
    evidence = {'status': 'passed', 'applicationId': 'cn.bridgelab.v03mobile',
                'versionName': '5.2.2', 'versionCode': 100,
                'storageOrigin': 'http://127.0.0.1:51893',
                'certificateSHA256': signing, 'apkSHA256': digest(apk), 'apkBytes': apk.stat().st_size,
                'desktopReadySHA256': digest(READY), 'mainBundle': main, 'mainSHA256': expected[main],
                'verifiedWebFiles': len(expected), 'webFiles': expected}
    write_json(EVIDENCE / 'ANDROID-PACKAGE.json', evidence)
    print(f'APK verified with {len(expected)} exact web files, SHA-256 {evidence["apkSHA256"]}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apk', type=Path)
    parser.add_argument('--signing')
    options = parser.parse_args()
    if options.apk:
        require(options.signing, 'Verified signing certificate is required')
        verify(options.apk, options.signing)
    else:
        stage()
