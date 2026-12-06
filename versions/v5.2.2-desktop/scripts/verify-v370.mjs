import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const receipt='artifacts/v370-library/FINAL_SOURCE_FREEZE.json';
const hash=p=>createHash('sha256').update(fs.readFileSync(path.join(root,p))).digest('hex');
function inventory(dir,prefix='') { const result={};for(const e of fs.readdirSync(path.join(root,dir),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
 if(e.name==='__pycache__'||e.name.endsWith('.pyc'))continue;
 const relative=prefix+e.name,p=dir+'/'+e.name;if(e.isDirectory())Object.assign(result,inventory(p,relative+'/'));else if(e.isFile())result[relative]=hash(p);else throw Error('Unexpected link '+p);
}return result; }
function sourceInventory(){const result={};for(const dir of ['src','public','scripts','tests','vendor','docs'])for(const[n,h]of Object.entries(inventory(dir)))result[dir+'/'+n]=h;
 for(const e of fs.readdirSync(root,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)))if(e.isFile())result[e.name]=hash(e.name);return result;}
if(process.argv.includes('--freeze')){
 assert(!fs.existsSync(path.join(root,receipt)),'Freeze already exists; preserve the accepted generation');
 const gen=process.argv[process.argv.indexOf('--build')+1];assert(/^v\d{3}$/.test(gen),'Supply --build vNNN');
 const buildPath=`artifacts/v370-library/builds/${gen}/BUILD.json`,build=JSON.parse(fs.readFileSync(path.join(root,buildPath),'utf8'));
 const acceptance=JSON.parse(fs.readFileSync(path.join(root,'artifacts/v370-library/FINAL_ACCEPTANCE.json'),'utf8'));
 assert.equal(build.status,'passed');assert.equal(acceptance.status,'passed');assert.equal(acceptance.buildGeneration,gen);
 for(const[n,h]of Object.entries(build.sourceFiles))assert.equal(hash('src/'+n),h,'Source changed since build '+n);
 assert(!fs.existsSync(path.join(root,'dist')),'Do not overwrite a promoted dist');
 fs.cpSync(path.join(root,`artifacts/v370-library/builds/${gen}/dist`),path.join(root,'dist'),{recursive:true,errorOnExist:true,force:false});
 assert.deepEqual(inventory('dist'),build.distFiles);
 const result={version:'3.7.0',status:'passed',buildGeneration:gen,createdAt:new Date().toISOString(),files:sourceInventory(),distFiles:build.distFiles,
 mainBundle:build.mainBundle,mainSHA256:build.mainSHA256,playWorker:build.playWorker,playWorkerSHA256:build.playWorkerSHA256,
 acceptanceSHA256:hash('artifacts/v370-library/FINAL_ACCEPTANCE.json'),buildReceiptSHA256:hash(buildPath)};
 fs.writeFileSync(path.join(root,receipt),JSON.stringify(result,null,2)+'\n',{flag:'wx'});
}
const frozen=JSON.parse(fs.readFileSync(path.join(root,receipt),'utf8'));assert.equal(frozen.version,'3.7.0');assert.equal(frozen.status,'passed');
assert.deepEqual(sourceInventory(),frozen.files,'Source differs from accepted freeze');assert.deepEqual(inventory('dist'),frozen.distFiles,'Delivered web resources differ');
assert.equal(hash('dist/'+frozen.mainBundle),frozen.mainSHA256);assert.equal(hash('artifacts/v370-library/FINAL_ACCEPTANCE.json'),frozen.acceptanceSHA256);
console.log(JSON.stringify({status:'passed',sourceFiles:Object.keys(frozen.files).length,distFiles:Object.keys(frozen.distFiles).length,main:frozen.mainBundle,freezeSHA256:hash(receipt)}));
