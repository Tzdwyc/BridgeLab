import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const baseline=path.resolve(root,'../v3.6.6-desktop');
const require=createRequire(path.join(root,'package.json')),ts=require('typescript');
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const saved=JSON.parse(fs.readFileSync(path.join(root,'artifacts/v370-library/BASELINE_FILES.json'),'utf8'));
const protectedPrefixes=['src/ai/','src/core/','src/controller/','src/online/','src/tutorial/','src/diagnostics/','src/platform/','src/analysis/vendor/','public/'];
const protectedFiles=Object.entries(saved.files).filter(([name])=>protectedPrefixes.some(prefix=>name.startsWith(prefix)));
for(const[name,digest]of protectedFiles)assert.equal(sha(path.join(root,name)),digest,'Protected engine/model changed: '+name);
for(const name of ['adapter.ts','client.ts','engine.ts','types.ts','worker.ts']) {
 const file='src/analysis/'+name;if(saved.files[file])assert.equal(sha(path.join(root,file)),saved.files[file],'Analysis solver changed: '+file);
}
assert.equal(fs.readFileSync(path.join(root,'src/match/engine.ts'),'utf8').replaceAll('\r\n','\n'),
 fs.readFileSync(path.join(baseline,'src/match/engine.ts'),'utf8').replaceAll('\r\n','\n').replace("softwareVersion: '3.0.0'","softwareVersion: '3.7.0'"),'Match engine may only change version metadata');
function sourceInventory(dir,prefix='src/'){const entries=[];for(const item of fs.readdirSync(dir,{withFileTypes:true})){
 const rel=prefix+item.name,p=path.join(dir,item.name);if(item.isDirectory())entries.push(...sourceInventory(p,rel+'/'));else entries.push(rel);
}return entries;}
const changed=sourceInventory(path.join(root,'src')).filter(name=>/\.(?:ts|tsx|mts)$/.test(name)&&(!saved.files[name]||sha(path.join(root,name))!==saved.files[name]));
changed.push('vite.config.ts');
function diagnostics(base){
 const configPath=path.join(base,'tsconfig.build.json'),c=ts.readConfigFile(configPath,ts.sys.readFile);
 assert(!c.error);const parsed=ts.parseJsonConfigFileContent(c.config,ts.sys,base,undefined,configPath);
 const targets=changed.filter(name=>fs.existsSync(path.join(base,name)));
 const declarations=parsed.fileNames.filter(name=>/\.d\.(?:ts|mts)$/.test(name));
 const program=ts.createProgram([...new Set([...targets.map(name=>path.join(base,name)),...declarations])],{...parsed.options,noEmit:true});
 const diagnostics=[...parsed.errors,...program.getOptionsDiagnostics()];
 for(const name of targets){const source=program.getSourceFile(path.join(base,name));assert(source);diagnostics.push(...program.getSyntacticDiagnostics(source),...program.getSemanticDiagnostics(source));}
 return diagnostics.map(d=>({code:d.code,category:d.category,
   file:d.file?path.relative(base,d.file.fileName).replaceAll('\\','/'):null,
   message:ts.flattenDiagnosticMessageText(d.messageText,'\n'),
   sourceLine:d.file&&d.start!==undefined?d.file.text.split(/\r?\n/)[d.file.getLineAndCharacterOfPosition(d.start).line].trim():null}));
}
const original=diagnostics(baseline),current=diagnostics(root);
const key=d=>JSON.stringify([d.file,d.code,d.message,d.sourceLine?.replaceAll('3.6.6','3.7.0')]);
const prior=new Map();for(const d of original)prior.set(key(d),(prior.get(key(d))??0)+1);
const inherited=[],added=[];for(const d of current){const k=key(d),count=prior.get(k)??0;if(count){inherited.push(d);prior.set(k,count-1);}else added.push(d);}
const errors=added.filter(d=>d.category===ts.DiagnosticCategory.Error);
const output={version:'3.7.0',status:errors.length?'failed':'passed',typescript:ts.version,
 protectedFiles:protectedFiles.length,enginesAndModelsUnchanged:true,
 baselineDiagnostics:original,currentDiagnostics:current,inheritedDiagnostics:inherited,newDiagnostics:added,
 scope:'Semantic checks on every new/changed TypeScript source and build config, with diagnostics compared against same baseline files; unchanged engine internals and historical tests not rechecked',
 checkedFiles:changed,
 generatedAt:new Date().toISOString()};
const gen=process.argv[2]??'working';assert(/^[a-z0-9-]+$/i.test(gen));
const out=path.join(root,`artifacts/v370-library/TYPECHECK-${gen}.json`);
fs.writeFileSync(out,JSON.stringify(output,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({status:output.status,baselineErrors:original.filter(x=>x.category===1).length,
 inheritedErrors:inherited.filter(x=>x.category===1).length,newErrors:errors.length,protectedFiles:protectedFiles.length,report:out}));
if(errors.length){console.log(JSON.stringify(errors,null,2));process.exitCode=1;}
