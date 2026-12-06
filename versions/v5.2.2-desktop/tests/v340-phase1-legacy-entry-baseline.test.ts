import { expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { robotStepWithAdvisor as legacyLocal } from '../../v3.3.3-desktop/src/controller/robot';
import { LanRoom as LegacyRoom } from '../../v3.3.3-desktop/src/online/room';
import { getSLModelState as legacyModel, setSLProfile as legacyProfile, SL_PROFILES } from '../../v3.3.3-desktop/src/ai/neural/browser-model';
import { LAN_SUPPORTED_AGREEMENTS } from '../../v3.3.3-desktop/src/online/protocol';
import { biddingFixtures, fixtureGame } from './fixtures/v323-bidding';

it.skipIf(process.env.V340_LEGACY_BASELINE_RUN !== '1')('records untouched v333 local and LAN calls at the two existing competitive keycard contexts',async()=>{
 const output='artifacts/v340-sequential-20261110/phase1/legacy-keycard-entry-baseline.json';
 if(existsSync(output))throw Error('Preserve the completed baseline; do not repeat queries');
 vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{}});
 vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>new Response(new Uint8Array(readFileSync(new URL('../../v3.3.3-desktop/public'+new URL(String(input),'http://localhost/').pathname,import.meta.url)))));
 const results:unknown[]=[];
 try{
  await legacyProfile('seed101-epoch08');
  expect(legacyModel().loadedWeightsSHA256).toBe(SL_PROFILES['seed101-epoch08'].weightsSHA256);
  for(const row of biddingFixtures.filter(row=>row.id.startsWith('competitive-keycard-'))){
   const before=fixtureGame(row);
   const local=await legacyLocal(before,row.system,'challenge',{advise:async()=>{throw Error('No play or DDS permitted');}});
   const room=new LegacyRoom({biddingSystem:row.system});
   try{
    const joined=room.request({kind:'join',roomCode:room.roomCode,seat:'S',nonce:'a'.repeat(64),supportedAgreements:LAN_SUPPORTED_AGREEMENTS});
    if(!joined.ok)throw Error(joined.code);
    Object.assign(room,{game:before,started:true});
    const response=room.request({kind:'poll',token:joined.token,supportedAgreements:LAN_SUPPORTED_AGREEMENTS});
    if(!response.ok)throw Error(response.code);
    expect(local.game.auction).toHaveLength(before.auction.length+1);expect(response.snapshot.auction).toHaveLength(before.auction.length+1);
    results.push({id:row.id,legacyFixtureExpected:row.expected,legacyDesktopCall:local.game.auction.at(-1)?.call,legacyLanCall:response.snapshot.auction.at(-1)?.call,legacyDesktopTrace:legacyModel().lastBid});
   }finally{room.dispose();}
  }
  expect(results).toHaveLength(2);
  const sources=['src/controller/robot.ts','src/online/room.ts','src/ai/lan-bidding.ts','src/ai/bid-strategy.ts'].map(file=>({file,sha256:createHash('sha256').update(readFileSync(new URL('../../v3.3.3-desktop/'+file,import.meta.url))).digest('hex')}));
  writeFileSync(output,JSON.stringify({valid:true,sourceVersion:'untouched-v3.3.3-desktop',actualDefaultModelCalls:2,newMotherDeals:0,training:0,ddsCalls:0,sourceHashes:sources,results},null,2)+'\n');
 }finally{vi.unstubAllGlobals();}
});
