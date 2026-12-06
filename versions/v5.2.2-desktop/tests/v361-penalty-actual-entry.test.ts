/** Independent bounded acceptance: existing holdings and explicit prefix variants.
 * Hidden padding only maintains controller integrity; no new mother deal or DDS. */
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { agreementVersionFor } from '../src/ai/bid-strategy';
import { setSLProfile, getSLModelState, SL_PROFILES } from '../src/ai/neural/browser-model';
import { suggestSystemBid as previousSuggest } from '../../v3.6.0-desktop/src/ai/bid-strategy';
import { setSLProfile as previousSetProfile } from '../../v3.6.0-desktop/src/ai/neural/browser-model';
import { publicCallMeaningAt, publicPlayerConstraints, classifyDoubleAt, naturalSuitMinimum } from '../src/ai/bidding-semantics';
import { publicCallMeaningAt as previousMeaning } from '../../v3.6.0-desktop/src/ai/bidding-semantics';
import { presentCall } from '../src/ai/bidding-presentation';
import { evaluateHand } from '../src/ai/bidding';
import { adjustPenaltyDouble } from '../src/ai/penalty-doubles';
import { assessCompetitivePenaltyDouble } from '../src/ai/competition';
import { evaluateHighContractPenalty } from '../src/ai/high-contract-penalty';
import { LanRoom } from '../src/online/room';
import { LAN_SUPPORTED_AGREEMENTS, createJoinNonce, type RoomResponse } from '../src/online/protocol';
import { applyAction, newGameFromDeal } from '../src/core/game';
import { deck } from '../src/core/deal';
import { legalCalls } from '../src/core/auction';
import { robotStepWithAdvisor } from '../src/controller/robot';
import { SEATS, type Hands, type GameState, type Seat, type Card, type Suit, type Strain, type Call, type AuctionEntry, type Vulnerability } from '../src/core/types';
import { observe, type BiddingObservation } from '../src/ai/observation';
import type { BiddingSystem } from '../src/ai/systems';
import { toRecord as baselineToRecord } from '../../v3.6.0-desktop/src/core/game';
import { encodeSession as baselineEncodeSession } from '../../v3.6.0-desktop/src/persistence/session';
import { decodeSession, STORAGE_KEY } from '../src/persistence/session';

const directory='artifacts/v361-penalty-20261110';
const run=process.env.V361_INDEPENDENT_RUN??new Date().toISOString().replace(/[:.]/g,'-');
const records:unknown[]=[];
const sha='41556ff0f83ced20eeea66a853b87269f3de0ac62b1aca75abce4bf9a63275e3';
const parse=(s:string):Call=>s==='P'?{kind:'pass'}:s==='X'?{kind:'double'}:s==='XX'?{kind:'redouble'}:{kind:'bid',level:+s[0],strain:s.slice(1) as Strain};
function position(prefix:string,holding:string,first:Seat='N',vulnerability:Vulnerability='None'):BiddingObservation {
 const auction:AuctionEntry[]=prefix.split(' ').filter(Boolean).map((s,i)=>({seat:SEATS[(SEATS.indexOf(first)+i)%4],call:parse(s)}));
 const seat=SEATS[(SEATS.indexOf(first)+auction.length)%4];
 const hand:Card[]=holding.split('.').flatMap((p,i)=>[...p.replace('-','')].map(s=>{const suit=(['S','H','D','C'] as Suit[])[i],rank='23456789TJQKA'.indexOf(s)+2;return {id:`${suit}${rank}`,suit,rank};}));
 expect(hand).toHaveLength(13);
 return {phase:'auction',board:1,vulnerability,seat,actingSeat:seat,auction,hand,legalCalls:legalCalls(auction,seat)};
}
const internal=(room:LanRoom)=>room as unknown as {game:GameState;revision:number;pendingRobot?:unknown;biddingFailure?:unknown};
const ok=(r:RoomResponse)=>{if(!r.ok)throw Error(`${r.code}:${r.message}`);return r;};
function gameAt(obs:BiddingObservation,system:BiddingSystem) {
 const hands=Object.fromEntries(SEATS.map(s=>[s,[]])) as unknown as Hands;
 hands[obs.seat]=structuredClone(obs.hand);
 const ids=new Set(obs.hand.map(c=>c.id)),padding=deck().filter(c=>!ids.has(c.id));
 for(const s of SEATS)if(s!==obs.seat)hands[s]=padding.splice(0,13);
 let game=newGameFromDeal(obs.board,'existing-fixture/padding-not-model-input',hands,obs.auction[0]?.seat??obs.seat,obs.vulnerability);
 game={...game,biddingSystem:system,agreementVersion:agreementVersionFor(system)};
 for(const e of obs.auction)game=applyAction(game,{kind:'call',seat:e.seat,call:e.call});
 expect(observe(game)).toEqual(obs);return game;
}
async function bothEntries(obs:BiddingObservation,system:BiddingSystem,expectedWeights:string=sha) {
 const room=new LanRoom({biddingSystem:system,now:()=>0,timeoutMs:10000});
 const request=(p:object)=>room.request({...p,supportedAgreements:LAN_SUPPORTED_AGREEMENTS});
 const human=SEATS[(SEATS.indexOf(obs.seat)+1)%4];
 const token=ok(request({kind:'join',roomCode:room.roomCode,seat:human,nonce:createJoinNonce()})).token!;
 let serial=0;const action=(action:object)=>ok(request({kind:'action',token,id:`ind-${serial++}`,revision:internal(room).revision,action}));
 action({kind:'ready',ready:true});action({kind:'startWithRobots'});internal(room).game=gameAt(obs,system);
 const before=internal(room).game,count=getSLModelState().appliedBids;
 try {
  const local=await robotStepWithAdvisor(before,system,'challenge',{advise:async()=>{throw Error('No play');}},false,true);
  expect(getSLModelState().appliedBids).toBe(count);
  ok(request({kind:'poll',token}));
  for(let i=0;i<3000&&internal(room).pendingRobot;i++)await new Promise(r=>setTimeout(r,1));
  expect(internal(room).pendingRobot).toBeUndefined();expect(internal(room).biddingFailure).toBeUndefined();
  expect(internal(room).game).toEqual(local.game);
  const call=local.game.auction.at(-1)!.call;
  if(system!=='precision') {
   expect(local.bidTrace?.loadedWeightsSHA256).toBe(expectedWeights);
   expect(local.bidTrace).toEqual(getSLModelState().lastBid);
   expect(getSLModelState().appliedBids).toBe(count+1);
  }else{expect(local.bidTrace).toBeNull();expect(getSLModelState().appliedBids).toBe(count);}
  return {call,localTrace:local.bidTrace,lanCall:internal(room).game.auction.at(-1)!.call,parity:true};
 }finally{room.dispose();}
}
beforeAll(async()=>{
 vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{}});
 vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>new Response(new Uint8Array(readFileSync(new URL('../public'+new URL(String(input),'http://local').pathname,import.meta.url)))));
 await setSLProfile('seed101-epoch08');await previousSetProfile('seed101-epoch08');
 expect(SL_PROFILES['seed101-epoch08'].weightsSHA256).toBe(sha);
 expect(createHash('sha256').update(readFileSync('public/models/sl/seed101-epoch08/sl.bin')).digest('hex')).toBe(sha);
});
function save(){mkdirSync(directory,{recursive:true});writeFileSync(`${directory}/${run.startsWith('original-profile')?'independent-original-profile':'independent-actual-entry'}-${run}.json`,JSON.stringify({scope:'Bounded existing holdings, old complete-fixture single-hand observations and explicit public-prefix variants. Deterministic hidden padding is not visible to model or assessment. No new mother deals, training, DDS, play continuation, randomized sweep or overall playing-strength claim.',run,newMotherDeals:0,training:0,DDSCalls:0,productionEditedByThisAudit:false,weightsSHA256:run.startsWith('original-profile')?SL_PROFILES['original-sl'].weightsSHA256:sha,records},null,2)+'\n');}
afterAll(()=>{save();vi.restoreAllMocks();vi.unstubAllGlobals();});

const rows=[
 {id:'four-hcp-onlead-seven-nt',source:'bidding-v032-foundations.test.ts:46 existing holding; direct7NT prefix variant',prefix:'7NT',holding:'T432.T764.A754.7',expectedX:true},
 {id:'five-hcp-onlead-seven-nt',source:'bidding-v032-foundations.test.ts:47 existing holding; direct7NT prefix variant',prefix:'7NT',holding:'9652.JT952.A9.92',expectedX:true},
 {id:'four-hcp-offlead-seven-nt',source:'same four-HCP holding; explicit offlead prefix variant',prefix:'7NT P P',holding:'T432.T764.A754.7',expectedX:false},
 {id:'own-sixteen-six-nt-no-ownbid',source:'penalty-overbid strongDiamondDefense N holding; 6NT prefix variant',prefix:'6NT',holding:'AKT9.A84.A9876.J',expectedX:true},
 {id:'own-sixteen-six-nt-offlead',source:'same strongDiamondDefense holding; bounded offlead6NT variant',prefix:'6NT P P',holding:'AKT9.A84.A9876.J',expectedX:true},
 {id:'own-sixteen-six-nt-known-partner',source:'same strongDiamondDefense holding; bounded 6NT variant with partner direct1NT opening HCP promise, actingS',prefix:'1NT 6NT',holding:'AKT9.A84.A9876.J',expectedX:true},
 {id:'own-sixteen-seven-nt-no-ownbid',source:'same strongDiamondDefense N holding; 7NT prefix variant',prefix:'7NT',holding:'AKT9.A84.A9876.J',expectedX:true},
 {id:'own-sixteen-positive-three-nt',source:'penalty-overbid strongDiamondDefense N at existing prefix',prefix:'1D 1S P 3NT',holding:'AKT9.A84.A9876.J',expectedX:true,vulnerability:'EW' as Vulnerability},
 {id:'same-sixteen-negative-three-nt',source:'penalty-overbid madeWithSameHcp N at existing prefix',prefix:'1D 1S P 3NT',holding:'KQJ9.KQ4.KJ876.J',expectedX:false,vulnerability:'EW' as Vulnerability},
 {id:'weak-four-three-nt',source:'foundations46 existing low hand; direct3NT variant',prefix:'3NT',holding:'T432.T764.A754.7',expectedX:false},
 {id:'public-running-spades-negative',source:'penalty-overbid opponentsCanRunSpades N existing prefix',prefix:'1D 2S P 3NT',holding:'75.AK6.AQ9843.K7',expectedX:false,vulnerability:'EW' as Vulnerability},
 {id:'eighteen-5h-explicit-presumed-prefix',source:'user supplied board16 holding; presumed W P N P E4S S5H W P N P ONLY. Original full auction unknown, not an original reproduction.',first:'W' as Seat,prefix:'P P 4S 5H P P',holding:'KQ9.AJ72.8.AKJ63',expectedX:true},
 {id:'short-trump-five-spades',source:'penalty-doubles twoTopTrumps N; existing explicit five-level prefix',prefix:'1H 1S 4H 5S',holding:'AK.K9876.AK84.QJ',expectedX:true,vulnerability:'EW' as Vulnerability},
];
for(const system of ['sayc','two-over-one','precision'] as const) for(const row of rows) it(`${system}: ${row.id} actual local/LAN and P/X/natural decision`,async()=>{
 const obs=position(row.prefix,row.holding,row.first,row.vulnerability),selected=await bothEntries(obs,system);
 const evaluation=assessCompetitivePenaltyDouble(obs,system,{highOnly:true});
 const assessment=evaluateHighContractPenalty(obs,system);
 const incoming=[parse('P'),parse('X'),...(obs.legalCalls.find(c=>c.kind==='bid')?[obs.legalCalls.find(c=>c.kind==='bid')!]:[])];
 const transitions=incoming.map(input=>({input,adjustment:adjustPenaltyDouble(obs,input,system),final:adjustPenaltyDouble(obs,input,system)?.call??input}));
 const auction=[...obs.auction,{seat:obs.seat,call:selected.call}],meaning=publicCallMeaningAt(auction,obs.auction.length,system),merged=publicPlayerConstraints(auction,obs.seat,system);
 const naturalMinimums=Object.fromEntries((['S','H','D','C'] as Suit[]).map(suit=>[suit,naturalSuitMinimum(auction,obs.seat,suit,system)]));
 records.push({...row,system,hcp:evaluateHand(obs.hand).hcp,...selected,evaluation,assessment,transitions,meaning,merged,naturalMinimums,presentation:presentCall(obs.auction,obs.seat,selected.call,system)});save();
 expect(evaluation,row.id).toBe(row.expectedX);
 expect(assessment,row.id+' reaches shared evaluation').toBeDefined();
 expect(assessment!.ownHcp).toBe(evaluateHand(obs.hand).hcp);
 expect(assessment!.enemy.estimate+assessment!.partner.estimate+assessment!.ownHcp).toBeCloseTo(40,8);
 expect(assessment!.defenseTarget).toBe(8-assessment!.target.level);
 expect(assessment!.qualifies).toBe(row.expectedX);
 expect(assessment!.qualifies,row.id+' final decision follows defensive-trick forecast').toBe(assessment!.certificate||assessment!.forecast.tricks>=assessment!.defenseTarget);
 expect(assessment!.forecast.tricks).toBeCloseTo(Math.max(assessment!.resources.cashable,Math.max(0,assessment!.forecast.ownTricks+assessment!.forecast.partnerContribution-assessment!.forecast.discounts.reduce((sum,discount)=>sum+discount.tricks,0))),8);
 expect(assessment!.resources.projectedTricks).toBe(assessment!.forecast.tricks);
 if(system!=='precision')expect(selected.localTrace?.penaltyAssessment).toMatchObject({ownHcp:assessment!.ownHcp,target:assessment!.target,defenseTarget:assessment!.defenseTarget,forecast:assessment!.forecast,qualifies:assessment!.qualifies,certificate:assessment!.certificate});
 if(assessment!.qualifies&&!assessment!.certificate)expect(assessment!.forecast.tricks).toBeGreaterThanOrEqual(assessment!.defenseTarget);
 if(row.id==='own-sixteen-six-nt-offlead'){expect(assessment!.certificate).toBe(false);expect(assessment!.resources.onLead).toBe(false);}
 if(row.id==='own-sixteen-six-nt-known-partner'){
  expect(assessment!.partner.known).toBe(true);expect(assessment!.partner.sources.length).toBeGreaterThan(0);
  expect(assessment!.partner.range.min).toBeGreaterThan(0);expect(assessment!.partner.range.max).toBeLessThan(40-assessment!.ownHcp);
 }
 if(row.id.includes('four-hcp')||row.id.includes('five-hcp')){
  expect(assessment!.resources.onLead).toBe(!row.id.includes('offlead'));
  expect(assessment!.certificate).toBe(!row.id.includes('offlead'));
 }
 if(row.id==='four-hcp-onlead-seven-nt'||row.id==='five-hcp-onlead-seven-nt'){
  expect(meaning.hcpRange).toBeUndefined();expect(meaning.suitMinimums).toEqual({});
  expect(merged.hcpRange).toBeUndefined();expect(merged.pointSources).toEqual([]);expect(merged.lengthSources).toEqual([]);
  expect(merged.suitMinimums).toEqual({C:0,D:0,H:0,S:0});expect(naturalMinimums).toEqual({S:0,H:0,D:0,C:0});
 }
 if(row.expectedX){expect(selected.call.kind,row.id).toBe('double');for(const transition of transitions)expect(transition.final.kind,row.id+' '+transition.input.kind).toBe('double');}
 else{expect(selected.call.kind,row.id).not.toBe('double');for(const transition of transitions)expect(transition.final.kind,row.id+' '+transition.input.kind).not.toBe('double');}
 if(selected.call.kind==='double'){
  expect(classifyDoubleAt(auction,obs.auction.length,system)).toBe('penalty');
  const {hcp,lengths}=evaluateHand(obs.hand);
  if(meaning.hcpRange)expect(hcp).toBeGreaterThanOrEqual(meaning.hcpRange.min);
  for(const suit of ['S','H','D','C'] as Suit[])expect(lengths[suit]).toBeGreaterThanOrEqual(meaning.suitMinimums[suit]??0);
  if(merged.hcpRange){expect(merged.hcpRange.min).toBeLessThanOrEqual(merged.hcpRange.max);expect(hcp).toBeGreaterThanOrEqual(merged.hcpRange.min);}
 }
},30000);

const controls=[
 {id:'drury-third-seat',system:'two-over-one' as const,prefix:'P P 1S P',holding:'KQ4.J83.A65.9872',source:'v340-phase1-bidding:67'},
 {id:'natural-fsf-gameforce',system:'two-over-one' as const,prefix:'1C P 1H P 1S P',holding:'94.AJ72.A9.AJ962',source:'v360-fsf-actual-entry archived7756'},
 {id:'sayc-fourth-suit',system:'sayc' as const,prefix:'1C P 1H P 1S P',holding:'94.AJ72.A9.AJ962',source:'v360-fsf-actual-entry archived7756'},
 {id:'precision-strong-club',system:'precision' as const,prefix:'',holding:'AQJ2.KQ3.A842.76',source:'v340-phase1-bidding:89'},
 {id:'takeout-double-target',system:'sayc' as const,prefix:'1H',holding:'2.AQJ987.K842.93',source:'penalty-doubles preserved convention holding and prefix'},
 {id:'artificial-stayman-lead-direction',system:'sayc' as const,prefix:'1NT P 2C',holding:'2.AQJ987.K842.93',source:'penalty-doubles preserved convention holding and prefix'},
];
for(const row of controls)it(`unchanged control: ${row.id}`,async()=>{
 const obs=position(row.prefix,row.holding),selected=await bothEntries(obs,row.system),baseline=await previousSuggest(obs,{system:row.system,allowLookahead:false});
 const auction=[...obs.auction,{seat:obs.seat,call:selected.call}],meaning=publicCallMeaningAt(auction,obs.auction.length,row.system),oldMeaning=previousMeaning(auction,obs.auction.length,row.system);
 const proposedX=[...obs.auction,{seat:obs.seat,call:parse('X')}];
 const xMeaning=obs.legalCalls.some(c=>c.kind==='double')?publicCallMeaningAt(proposedX,obs.auction.length,row.system):undefined;
 records.push({...row,...selected,baseline,meaning,xMeaning});save();
 expect(selected.call,row.id).toEqual(baseline.call);expect(meaning).toEqual(oldMeaning);
 if(xMeaning&&['takeout-double-target','artificial-stayman-lead-direction'].includes(row.id))expect(xMeaning).toEqual(previousMeaning(proposedX,obs.auction.length,row.system));
},30000);

it('exports exactly two original-user-deal UI positions and checks their default robot entries',async()=>{
 const holdings={N:'63.K83.AKQJT.Q75',E:'KQ9.AJ72.8.AKJ63',S:'74.QT965.9762.92',W:'AJT852.4.543.T84'};
 const original=Object.fromEntries(SEATS.map(seat=>[seat,position('',holdings[seat]).hand])) as Hands;
 expect(SEATS.map(seat=>evaluateHand(original[seat]).hcp)).toEqual([15,18,2,5]);
 expect(new Set(SEATS.flatMap(seat=>original[seat].map(c=>c.id))).size).toBe(52);
 const fixtures=[];
 for(const variant of ['positive-original-east','negative-original-south-rotated-east'] as const){
  // Every card and complete hand is preserved. One cyclic seat rotation only.
  const hands=variant==='positive-original-east'?original:{N:original.E,E:original.S,S:original.W,W:original.N};
  let game=newGameFromDeal(1,'user-board16-existing-deal-explicit-N7NT-prefix',hands,'N','EW');
  game={...game,biddingSystem:'two-over-one',agreementVersion:agreementVersionFor('two-over-one')};
  game=applyAction(game,{kind:'call',seat:'N',call:parse('7NT')});
  const obs=observe(game);if(obs.phase!=='auction')throw Error('Expected auction');
  expect(obs.seat).toBe('E');
  const selected=await robotStepWithAdvisor(game,'two-over-one','challenge',{advise:async()=>{throw Error('No play');}},false,true);
  const assessment=evaluateHighContractPenalty(obs,'two-over-one');
  const record=baselineToRecord(game);
  const session=JSON.parse(baselineEncodeSession({game,undo:[],history:[],delay:650,biddingSystem:'two-over-one',gameSystem:'two-over-one',playStrength:'challenge',activeMatch:null}));
  expect(baselineToRecord(decodeSession(JSON.stringify(session)).game!)).toEqual(record);
  const row={id:variant,source:'User screenshot transcribed four hands; original board16, test board1 solely for empty sequential-history save compatibility.',sourceScreenshot:'F:/Bridge/.codex-attachments/5b4b993b-b88e-49fa-bafa-ce02d467ffe2/5af84fdc-1c8a-4d62-9dc3-a2a363c09de1/1000046939.jpg',auctionBoundary:'Explicit N7NT public-prefix variant. Original full auction remains unknown; this does not reproduce original final Pass.',rotation:variant==='positive-original-east'?'none':'old E→N, old S→E, old W→S, old N→W',holdings,record,storageKey:STORAGE_KEY,session,expectedCall:parse(variant==='positive-original-east'?'X':'P'),actualCall:selected.game.auction.at(-1)!.call,trace:selected.bidTrace,assessment};
  fixtures.push(row);records.push(row);save();
  expect(row.actualCall).toEqual(row.expectedCall);
 }
 mkdirSync(directory,{recursive:true});writeFileSync(`${directory}/independent-ui-fixtures-${run}.json`,JSON.stringify({newMotherDeals:0,scope:'Exactly two positions on the supplied complete user deal: one unchanged, one cyclic rotation. N7NT is an explicit prefix variant.',fixtures},null,2)+'\n');
});

it('original profile shares the existing high-contract public defense in actual local and LAN entries',async()=>{
 const originalSha='96cc4c3c993d168657e216b8b3bf3ebb681493b965dd6c908ecdee14d45b375f';
 expect(SL_PROFILES['original-sl'].weightsSHA256).toBe(originalSha);
 expect(createHash('sha256').update(readFileSync('public/models/sl/original-sl/sl.bin')).digest('hex')).toBe(originalSha);
 await setSLProfile('original-sl');
 try{
  for(const system of ['sayc','two-over-one'] as const)for(const prefix of ['7NT','3NT']){
   const obs=position(prefix,'T432.T764.A754.7'),selected=await bothEntries(obs,system,originalSha),assessment=evaluateHighContractPenalty(obs,system),expectedCall=parse(prefix==='7NT'?'X':'P');
   records.push({id:prefix==='7NT'?'original-profile-existing-four-ace-positive':'original-profile-existing-weak-three-nt-negative',source:'Same foundations46 4-HCP holding and direct prefixes already in the default matrix. Original model profile only; no new holding or prefix.',profile:'original-sl',system,prefix,holding:'T432.T764.A754.7',expectedCall,...selected,assessment});save();
   expect(selected.call).toEqual(expectedCall);expect(selected.localTrace?.profileId).toBe('original-sl');
   expect(selected.localTrace?.penaltyAssessment).toMatchObject({forecast:assessment!.forecast,qualifies:prefix==='7NT',defenseTarget:prefix==='7NT'?1:5});
  }
 }finally{await setSLProfile('seed101-epoch08');}
});
