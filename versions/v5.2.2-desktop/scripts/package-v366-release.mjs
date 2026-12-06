// Development command: approved source evidence workspace is required.
import path from 'node:path';import {spawnSync} from 'node:child_process';
const root=process.env.BRIDGELAB_V7_DESKTOP_STAGING;if(!root)throw Error('Set BRIDGELAB_V7_DESKTOP_STAGING to the approved desktop-build-staging directory');
const r=spawnSync(process.env.PYTHON??'python',[path.join(root,"package-v366.py"),...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});process.exitCode=r.status??1;
