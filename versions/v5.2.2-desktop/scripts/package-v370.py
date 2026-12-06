"""Package only accepted source, web resources and preserved verification evidence."""
from pathlib import Path
import hashlib, json, subprocess, zipfile

ROOT=Path(__file__).resolve().parent.parent
def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
subprocess.run(['node',str(ROOT/'scripts/verify-v370.mjs')],cwd=ROOT,check=True)
freeze=json.loads((ROOT/'artifacts/v370-library/FINAL_SOURCE_FREEZE.json').read_text(encoding='utf-8'))
files={n:ROOT/n for n in freeze['files']}
files.update({'dist/'+n:ROOT/'dist'/n for n in freeze['distFiles']})
evidence=ROOT/'artifacts/v370-library'
for p in evidence.rglob('*'):
    if p.is_file() and 'builds' not in p.relative_to(evidence).parts:
        files[p.relative_to(ROOT).as_posix()]=p
build=evidence/'builds'/freeze['buildGeneration']/'BUILD.json'
files[build.relative_to(ROOT).as_posix()]=build
manifest={'version':'3.7.0','files':{n:sha(p) for n,p in sorted(files.items())},'mainBundle':freeze['mainBundle'],'mainSHA256':freeze['mainSHA256']}
release=ROOT/'release';release.mkdir(exist_ok=True)
archive=release/'BridgeLab-v3.7.0-desktop.zip'
if archive.exists(): raise RuntimeError('Preserve existing release; do not overwrite')
with zipfile.ZipFile(archive,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
    for n,p in sorted(files.items()): z.write(p,n)
    z.writestr('RELEASE_MANIFEST.json',json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    actual=set(z.namelist())
    assert actual==set(files)|{'RELEASE_MANIFEST.json'}
    for n,digest in manifest['files'].items(): assert hashlib.sha256(z.read(n)).hexdigest()==digest,n
digest=sha(archive)
(release/(archive.name+'.sha256')).write_text(digest+'  '+archive.name+'\n',encoding='utf-8')
(release/'PACKAGE_VERIFICATION.json').write_text(json.dumps({'version':'3.7.0','status':'passed','archive':archive.name,'sha256':digest,'bytes':archive.stat().st_size,'verifiedFiles':len(files),'zipCRC':'passed','everyFileSHA256':'passed','nodeModulesIncluded':False},indent=2)+'\n',encoding='utf-8')
print(json.dumps({'status':'passed','archive':str(archive),'sha256':digest,'files':len(files)}))
