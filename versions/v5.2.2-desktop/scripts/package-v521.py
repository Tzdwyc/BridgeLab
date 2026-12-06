"""Stage and verify the BridgeLab v5.2.2 offline desktop ZIP."""

import argparse
import hashlib
import json
import re
from pathlib import Path
import zipfile


ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
RELEASE = ROOT / "release"
VERSION = "5.2.2"
ARCHIVE = RELEASE / f"BridgeLab-v{VERSION}-desktop.zip"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def inventory(root: Path) -> dict[str, str]:
    return {file.relative_to(root).as_posix(): digest(file) for file in sorted(root.rglob("*")) if file.is_file()}


def source_files() -> set[str]:
    selected = {
        f"启动BridgeLab-v{VERSION}.cmd", "index.html", "LICENSE", "README.md",
        "package.json", "package-lock.json", "tsconfig.json", "tsconfig.build.json", "vite.config.ts",
    }
    for folder in ("src", "public", "vendor", "docs"):
        selected.update(f"{folder}/{name}" for name in inventory(ROOT / folder))
    selected.update(f"scripts/{name}" for name in [
        "serve.mjs", "start-desktop.mjs", "start-desktop.ps1", "model-api.mjs", "model-api.d.mts",
        "model-chat-compat.mjs", "model-proxy.mjs", "model-system-proxy.ps1", "model-windows-store.mjs", "model-dpapi.ps1",
        "lan-proxy.mjs", "check-v521.mjs", "package-v521.py",
    ])
    for name in inventory(ROOT / "tests"):
        selected.add("tests/" + name)
    return selected


def check(archive: Path) -> dict:
    with zipfile.ZipFile(archive) as package:
        assert package.testzip() is None
        manifest = json.loads(package.read("RELEASE_MANIFEST.json"))
        assert manifest["version"] == VERSION
        files = manifest["files"]
        assert len(package.namelist()) == len(files) + 1
        assert set(package.namelist()) == set(files) | {"RELEASE_MANIFEST.json"}
        for name, expected in files.items():
            assert sha(package.read(name)) == expected and digest(ROOT / name) == expected, name
        assert manifest["mainSHA256"] == files["dist/" + manifest["mainBundle"]]
    return {**{name: manifest[name] for name in ("version", "mainBundle", "mainSHA256")},
            "status": "passed", "archive": ARCHIVE.name, "sha256": digest(archive),
            "bytes": archive.stat().st_size, "verifiedFiles": len(files)}


def package() -> dict:
    frontend = inventory(DIST)
    assert all(frontend.get(name) == expected for name, expected in inventory(ROOT / "public").items())
    page = (DIST / "index.html").read_text(encoding="utf-8")
    assert f"BridgeLab v{VERSION}" in page
    assert all(name in frontend for name in ("sw.js", ".vite/manifest.json"))
    main = re.search(r"assets/index-[^\x22\x27]+\.js", page).group()
    files = {name: digest(ROOT / name) for name in sorted(source_files())}
    files.update({"dist/" + name: expected for name, expected in frontend.items()})
    manifest = {"version": VERSION, "files": files, "mainBundle": main, "mainSHA256": frontend[main]}
    RELEASE.mkdir(parents=True, exist_ok=True)
    pending = ARCHIVE.with_suffix(".zip.pending")
    assert not ARCHIVE.exists() and not pending.exists()
    with zipfile.ZipFile(pending, "x", zipfile.ZIP_DEFLATED, compresslevel=6) as output:
        for name in files:
            output.write(ROOT / name, name)
        output.writestr("RELEASE_MANIFEST.json", json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    proof = check(pending)
    pending.rename(ARCHIVE)
    ARCHIVE.with_suffix(".zip.sha256").write_text(proof["sha256"] + "  " + ARCHIVE.name + "\n", encoding="utf-8")
    (RELEASE / "PACKAGE_VERIFICATION.json").write_text(json.dumps(proof, indent=2) + "\n", encoding="utf-8")
    return proof


parser = argparse.ArgumentParser()
parser.add_argument("--verify", action="store_true")
args = parser.parse_args()
print(json.dumps(check(ARCHIVE) if args.verify else package()))
