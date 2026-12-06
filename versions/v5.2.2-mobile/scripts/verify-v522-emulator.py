"""Verify the in-place release upgrade on the dedicated Android 14 emulator."""

import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone


ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parents[1]
SDK = Path(os.environ.get('ANDROID_HOME', 'C:/Users/ThinkPad/AppData/Local/Android/Sdk'))
PACKAGE = 'cn.bridgelab.v03mobile'
ACTIVITY = PACKAGE + '/cn.bridgelab.bridgelab_v03_mobile.MainActivity'
AVD_NAME = 'BridgeLab_API34'
ORIGIN = 'http://127.0.0.1:51893'
PREVIOUS = WORKSPACE / 'versions/v5.2.1-mobile/release/model-compatibility/BridgeLab-v5.2.1-mobile-android.apk'
PREVIOUS_VERSION = ('5.2.1', 99)
PREVIOUS_HASH = 'cfb000e21605dc0c1931508617d24309f605c0bdf661d96e4108e5c5adb4bcbe'
PREVIOUS_MAIN = 'assets/index-D9PUlHli.js'
PREVIOUS_MAIN_HASH = '9d553bcf1edfd41c530b301ebae47b27a34057d5913007b3367dcad2385c12ed'
CURRENT = ROOT / 'release/BridgeLab-v5.2.2-mobile-android.apk'
CURRENT_VERSION = ('5.2.2', 100)
PACKAGE_RECEIPT = WORKSPACE / 'artifacts/v522-qwen/ANDROID-PACKAGE.json'
CURRENT_NAV = ('学习', '游戏', '分析', '设置')
BOARD_MARKER = re.compile(r'第\s*\d+\s*副\s*·\s*[^·]+\s*·\s*[北东南西]家发牌')
AUCTION_STATUS = re.compile(r'轮到你叫牌|等待叫牌')
DECLARER_LABEL = re.compile(r'[北东南西]家庄')
# Android's WebView may prefix each accessible meter name with its current numeric value.
NORTH_SOUTH_SCORE = re.compile(r'(?:\d+(?:\.\d+)?,\s*)?南北已得墩数.*')
EAST_WEST_SCORE = re.compile(r'(?:\d+(?:\.\d+)?,\s*)?东西已得墩数.*')


def adb(*args):
    return subprocess.run([str(SDK / 'platform-tools/adb.exe'), '-s', OPTIONS.serial,
                           *map(str, args)], check=True, capture_output=True, timeout=60).stdout


def decoded(*args):
    return adb(*args).decode('utf-8', 'replace').strip()


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def version():
    installed = decoded('shell', 'dumpsys', 'package', PACKAGE)
    return (re.search(r'versionName=(\S+)', installed)[1],
            int(re.search(r'versionCode=(\d+)', installed)[1]))


def installed_apk_hash():
    output = decoded('shell', 'pm', 'path', PACKAGE)
    assert re.fullmatch(r'package:/[^\r\n]+\.apk', output), output
    return decoded('shell', 'sha256sum', output.removeprefix('package:')).split()[0]


def launch():
    adb('shell', 'am', 'force-stop', PACKAGE)
    output = decoded('shell', 'am', 'start', '-W', '-n', ACTIVITY)
    assert 'Status: ok' in output and 'LaunchState: COLD' in output, output
    return output


def install(path, *options):
    output = decoded('install', '--no-streaming', *options, path)
    assert 'Success' in output, output


def find(tree, label):
    def matches(value):
        normalized = value.strip().rstrip('→').rstrip()
        if isinstance(label, str):
            return normalized == label
        return label.fullmatch(normalized) is not None

    visible = []
    for node in tree.iter('node'):
        if not any(matches(node.get(name, '')) for name in ('text', 'content-desc')):
            continue
        x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
        if x2 > x1 and y2 > y1:
            visible.append(node)
    return next((node for node in visible if node.get('clickable') == 'true'),
                visible[0] if visible else None)


def wait_ui(*labels, scroll=False, match_all=True):
    remote = '/sdcard/bridgelab-v522-window.xml'
    for _ in range(6):
        try:
            adb('shell', 'uiautomator', 'dump', remote)
            tree = ET.fromstring(adb('exec-out', 'cat', remote))
            matches = all if match_all else any
            if matches(find(tree, label) is not None for label in labels):
                return tree
            for wait in ('Wait', '等待'):
                button = find(tree, wait)
                if button is not None and button.get('package') != PACKAGE:
                    tap(button)
                    break
            else:
                if scroll:
                    bounds = tree.find('node').get('bounds')
                    _, _, width, height = map(int, re.findall(r'\d+', bounds))
                    adb('shell', 'input', 'swipe', width // 2, height * 3 // 4,
                        width // 2, height // 3, 350)
        except (subprocess.CalledProcessError, ET.ParseError):
            pass
        time.sleep(1)
    raise RuntimeError(f'Missing WebView accessibility controls {labels}')


def tap(node):
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
    assert x2 > x1 and y2 > y1
    adb('shell', 'input', 'tap', (x1 + x2) // 2, (y1 + y2) // 2)


def screenshot(name):
    output = OPTIONS.output / name
    image = adb('exec-out', 'screencap', '-p')
    assert image.startswith(b'\x89PNG\r\n\x1a\n')
    output.write_bytes(image)
    return digest(output)


def open_settings(*navigation):
    tap(find(wait_ui(*navigation), '设置'))
    return wait_ui('四色花色')


def check_primary_navigation():
    for tab, destinations in (
        ('学习', ('桥牌教程',)), ('游戏', ('开始打牌', BOARD_MARKER)), ('分析', ('个人牌例库',)),
    ):
        tap(find(wait_ui(*CURRENT_NAV), tab))
        wait_ui(*destinations, match_all=False)


def portrait_dimensions(tree):
    bounds = tree.find('node').get('bounds')
    _, _, width, height = map(int, re.findall(r'\d+', bounds))
    assert height > width
    return dict(width=width, height=height)


def matching_label(node, pattern):
    return next(value for value in (node.get('content-desc', ''), node.get('text', ''))
                if pattern.fullmatch(value.strip()))


def capture_portrait_auction():
    tap(find(wait_ui(*CURRENT_NAV), '游戏'))
    destination = wait_ui('开始打牌', BOARD_MARKER, match_all=False)
    start = find(destination, '开始打牌')
    if start is not None:
        tap(start)
        wait_ui('开始一场牌局')
        robot_label = '整场主桌使用 AI 机器人'
        choice = find(wait_ui(robot_label, scroll=True), robot_label)
        assert choice.get('checkable') == 'true'
        if choice.get('checked') == 'true':
            tap(choice)
        assert find(wait_ui(robot_label), robot_label).get('checked') == 'false'
        tap(find(wait_ui('开始比赛', scroll=True), '开始比赛'))
    board = wait_ui(BOARD_MARKER, '体系卡', AUCTION_STATUS, '当前轮次')
    marker = find(board, BOARD_MARKER)
    return {**portrait_dimensions(board), 'boardAccessibilityLabel': matching_label(marker, BOARD_MARKER),
            'turnIndicatorVisible': True,
            'sha256': screenshot('webview-auction.png')}


def capture_portrait_play():
    tap(find(wait_ui(*CURRENT_NAV), '游戏'))
    board = wait_ui('轮到你叫牌', NORTH_SOUTH_SCORE, match_all=False)
    if find(board, NORTH_SOUTH_SCORE) is None:
        tap(find(wait_ui('选择 7 阶'), '选择 7 阶'))
        bid = find(wait_ui('叫 7NT'), '叫 7NT')
        assert bid.get('enabled') == 'true'
        tap(bid)
        board = wait_ui('轮到你叫牌', NORTH_SOUTH_SCORE, match_all=False)
        if find(board, '轮到你叫牌') is not None:
            tap(find(board, '不叫 Pass'))
    board = wait_ui(BOARD_MARKER, DECLARER_LABEL, NORTH_SOUTH_SCORE, EAST_WEST_SCORE)
    marker = find(board, BOARD_MARKER)
    left, top, right, bottom = map(int, re.findall(r'\d+', marker.get('bounds')))
    marker_width, marker_height = right - left, bottom - top
    assert abs(marker_width - marker_height) <= 2, (marker_width, marker_height)
    return {
        **portrait_dimensions(board),
        'boardAccessibilityLabel': matching_label(marker, BOARD_MARKER),
        'boardMarkerBounds': dict(left=left, top=top, width=marker_width, height=marker_height),
        'declarerAccessibilityLabel': matching_label(find(board, DECLARER_LABEL), DECLARER_LABEL),
        'scoreAccessibilityLabels': [matching_label(find(board, pattern), pattern)
                                     for pattern in (NORTH_SOUTH_SCORE, EAST_WEST_SCORE)],
        'sha256': screenshot('webview-play.png'),
    }


def check_live_bundle(relay, proof):
    manifest = json.loads(relay.get_asset('/mobile-build.json'))
    assert manifest['desktopVersion'] == CURRENT_VERSION[0]
    main_path = 'assets/' + manifest['desktopMainBundle']
    main_sha = hashlib.sha256(relay.get_asset('/' + main_path)).hexdigest()
    assert main_path == proof['mainBundle'] and main_sha == proof['mainSHA256']
    return main_path, main_sha


def record(name, result):
    with (OPTIONS.output / name).open('x', encoding='utf-8') as stream:
        json.dump(dict(verifiedAt=datetime.now(timezone.utc).isoformat(),
                       emulator=AVD_NAME, androidSdk=34, providerCalls=0, **result),
                  stream, ensure_ascii=False, indent=2)
        stream.write('\n')


class NativeRelay:
    def __enter__(self):
        self.port = int(decoded('forward', 'tcp:0', 'tcp:51893'))
        return self

    def __exit__(self, *_):
        adb('forward', '--remove', f'tcp:{self.port}')

    def get_asset(self, path):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=40)
        try:
            connection.request('GET', path, headers={'Host': '127.0.0.1:51893'})
            response = connection.getresponse()
            assert response.status == 200, (path, response.status)
            return response.read()
        finally:
            connection.close()


def baseline():
    # Only provision the baseline when the dedicated test emulator has no copy.
    installed = decoded('shell', 'pm', 'list', 'packages', PACKAGE).splitlines()
    if f'package:{PACKAGE}' not in installed:
        install(PREVIOUS)
    assert version() == PREVIOUS_VERSION, 'Expected stable v5.2.1 build 99 as the upgrade baseline.'
    assert installed_apk_hash() == PREVIOUS_HASH
    started = launch()
    wait_ui(*CURRENT_NAV)
    option = find(open_settings(*CURRENT_NAV), '四色花色')
    if option.get('checked') != 'true':
        tap(option)
    assert find(wait_ui('四色花色'), '四色花色').get('checked') == 'true'
    with NativeRelay() as relay:
        assert hashlib.sha256(relay.get_asset('/' + PREVIOUS_MAIN)).hexdigest() == PREVIOUS_MAIN_HASH
    record('BASELINE.json', dict(version=version(), apkSHA256=PREVIOUS_HASH,
                                  coldStart=started, fourColor=True,
                                  servedDesktopMainSHA256=PREVIOUS_MAIN_HASH))


def upgrade():
    before = json.loads((OPTIONS.output / 'BASELINE.json').read_text(encoding='utf-8'))
    assert before['apkSHA256'] == PREVIOUS_HASH and before['fourColor']
    proof = json.loads(PACKAGE_RECEIPT.read_text(encoding='utf-8'))
    assert proof['apkSHA256'] == digest(CURRENT)
    assert (proof['versionName'], proof['versionCode']) == CURRENT_VERSION
    install_receipt = OPTIONS.output / 'INSTALL-REPLACE.json'
    if not install_receipt.exists():
        assert version() == PREVIOUS_VERSION
        install(CURRENT, '-r')
        assert version() == CURRENT_VERSION
        record(install_receipt.name, dict(previous=before['version'], current=version(), apkSHA256=proof['apkSHA256']))
    else:
        assert json.loads(install_receipt.read_text(encoding='utf-8'))['apkSHA256'] == proof['apkSHA256']
    assert version() == CURRENT_VERSION
    assert installed_apk_hash() == proof['apkSHA256']
    started = launch()
    wait_ui(*CURRENT_NAV)
    home_sha = screenshot('webview-home.png')
    check_primary_navigation()
    settings = open_settings(*CURRENT_NAV)
    assert find(settings, '四色花色').get('checked') == 'true'
    with NativeRelay() as relay:
        main_path, main_sha = check_live_bundle(relay, proof)
        live_hashes = {
            path: hashlib.sha256(relay.get_asset('/' + path)).hexdigest()
            for path in proof['webFiles']
            if path != main_path and path.endswith(('.js', '.css'))
        }
        assert all(sha == proof['webFiles'][path] for path, sha in live_hashes.items())
        verified_css = {path: sha for path, sha in live_hashes.items() if path.endswith('.css')}
        verified_scripts = {path: sha for path, sha in live_hashes.items() if path.endswith('.js')}
        assert verified_css and verified_scripts
    record('ANDROID-EMULATOR.json', dict(
        status='passed', version=version(), previous=before['version'], apkSHA256=digest(CURRENT),
        installReplacePassed=True, coldStart=started, fourColorRetained=True,
        navigation=CURRENT_NAV, storageOrigin=ORIGIN, servedDesktopMainPath=main_path, servedDesktopMainSHA256=main_sha,
        servedStylesSHA256=verified_css, servedScriptsSHA256=verified_scripts,
        webViewHomeScreenshotSHA256=home_sha,
        physicalDeviceTest=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serial', default='emulator-5554')
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--capture-portrait-auction', action='store_true')
    parser.add_argument('--capture-portrait-play', action='store_true')
    parser.add_argument('--baseline-only', action='store_true')
    OPTIONS = parser.parse_args()
    assert re.fullmatch(r'emulator-\d+', OPTIONS.serial)
    assert decoded('emu', 'avd', 'name').splitlines()[0] == AVD_NAME
    assert decoded('shell', 'getprop', 'sys.boot_completed') == '1'
    assert decoded('shell', 'getprop', 'ro.build.version.sdk') == '34'
    assert decoded('shell', 'getprop', 'ro.product.cpu.abi') == 'x86_64'
    assert digest(PREVIOUS) == PREVIOUS_HASH
    assert decoded('shell', 'settings', 'get', 'global', 'airplane_mode_on') == '1'
    assert decoded('shell', 'settings', 'get', 'global', 'wifi_on') == '0'
    adb('shell', 'input', 'keyevent', '82')
    OPTIONS.output.mkdir(parents=True, exist_ok=True)
    if not (OPTIONS.output / 'BASELINE.json').exists():
        baseline()
    if not OPTIONS.baseline_only and not (OPTIONS.output / 'ANDROID-EMULATOR.json').exists():
        upgrade()
    if not OPTIONS.baseline_only and OPTIONS.capture_portrait_auction and not (OPTIONS.output / 'ANDROID-PORTRAIT-AUCTION.json').exists():
        record('ANDROID-PORTRAIT-AUCTION.json', capture_portrait_auction())
    if not OPTIONS.baseline_only and OPTIONS.capture_portrait_play and not (OPTIONS.output / 'ANDROID-PORTRAIT-PLAY.json').exists():
        record('ANDROID-PORTRAIT-PLAY.json', capture_portrait_play())
