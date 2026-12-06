import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const gen=process.argv[2]??'v001';assert(/^v\d{3}$/.test(gen));
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function inventory(dir,prefix=''){const entries={};for(const item of fs.readdirSync(dir,{withFileTypes:true})){
 const rel=prefix+item.name,p=path.join(dir,item.name);if(item.isDirectory())Object.assign(entries,inventory(p,rel+'/'));else entries[rel]=sha(p);
}return entries;}
const sourceFiles=inventory(path.join(root,'src'));
const out=path.join(root,'artifacts/v370-library/builds',gen);assert(!fs.existsSync(out),'Preserve existing build generation');
const check=spawnSync(process.execPath,[path.join(root,'scripts/check-v370.mjs'),gen],{cwd:root,encoding:'utf8',windowsHide:true});
process.stdout.write(check.stdout??'');process.stderr.write(check.stderr??'');
if(check.error)throw check.error;assert.equal(check.status,0,'Source check failed');
fs.mkdirSync(out,{recursive:true});
const require=createRequire(path.join(root,'package.json')),{build}=await import(pathToFileURL(require.resolve('vite')).href);
await build({root,configLoader:'runner',cacheDir:path.join(out,'cache'),build:{outDir:path.join(out,'dist'),emptyOutDir:false,manifest:true}});
assert.deepEqual(inventory(path.join(root,'src')),sourceFiles,'Source changed while compiling');
const dist=inventory(path.join(out,'dist')),pub=inventory(path.join(root,'public'));
for(const[name,digest]of Object.entries(pub))assert.equal(dist[name],digest,'Public/model drift '+name);
const workers=Object.keys(dist).filter(n=>/play-advisor-worker-.*\.js$/.test(n));assert.equal(workers.length,1);
const worker=fs.readFileSync(path.join(out,'dist',workers[0]),'utf8');assert(worker.includes('nt-executable-core-v7'));
const html=fs.readFileSync(path.join(out,'dist/index.html'),'utf8'),main=[...html.matchAll(/assets\/index-[^"']+\.js/g)].map(m=>m[0]);
assert.equal(new Set(main).size,1);assert(html.includes('3.7.0'));
const receipt={version:'3.7.0',status:'passed',generation:gen,distFiles:dist,mainBundle:main[0],mainSHA256:dist[main[0]],
 playWorker:workers[0],playWorkerSHA256:dist[workers[0]],sourceFiles,publicAndModelsUnchanged:true,sourceTypecheck:sha(path.join(root,`artifacts/v370-library/TYPECHECK-${gen}.json`)),physicalPhoneVerified:false};
fs.writeFileSync(path.join(out,'BUILD.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:'passed',generation:gen,dist:path.join(out,'dist'),main:main[0]}));
