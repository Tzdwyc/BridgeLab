/** Independent acceptance: archived single-hand fixtures, actual local model + LAN host.
 * The other hands only pad a controller state; no complete-deal/strength claim. */
import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { suggestSystemBid, agreementVersionFor } from '../src/ai/bid-strategy';
import { setSLProfile, getSLModelState, SL_PROFILES } from '../src/ai/neural/browser-model';
import { suggestSystemBid as previousSuggest } from '../../v3.5.0-desktop/src/ai/bid-strategy';
import { setSLProfile as previousSetProfile } from '../../v3.5.0-desktop/src/ai/neural/browser-model';
import { publicCallMeaningAt, analyzeAuctionSemantics, naturalSuitMinimum, publicPlayerConstraints } from '../src/ai/bidding-semantics';
import { publicCallMeaningAt as previousMeaning } from '../../v3.5.0-desktop/src/ai/bidding-semantics';
import { presentCall } from '../src/ai/bidding-presentation';
import { describeCall, evaluateHand } from '../src/ai/bidding';
import { LanRoom } from '../src/online/room';
import { LAN_SUPPORTED_AGREEMENTS, createJoinNonce, type RoomResponse } from '../src/online/protocol';
import { applyAction, newGameFromDeal } from '../src/core/game';
import { deck } from '../src/core/deal';
import { legalCalls, sameCall } from '../src/core/auction';
import { robotStepWithAdvisor } from '../src/controller/robot';
import { SEATS, type Hands, type GameState, type Seat, type Card, type Suit, type Strain, type Call, type AuctionEntry } from '../src/core/types';
import { observe, type BiddingObservation } from '../src/ai/observation';
import type { BiddingSystem } from '../src/ai/systems';

const directory='artifacts/v360-fsf-course-display-20261110';
const sha='41556ff0f83ced20eeea66a853b87269f3de0ac62b1aca75abce4bf9a63275e3';
const parse=(s:string):Call=>s==='P'?{kind:'pass'}:s==='X'?{kind:'double'}:s==='XX'?{kind:'redouble'}:{kind:'bid',level:+s[0],strain:s.slice(1) as Strain};
function position(prefix:string,holding:string,first:Seat='N'):BiddingObservation {
 const auction:AuctionEntry[]=prefix.split(' ').filter(Boolean).map((s,i)=>({seat:SEATS[(SEATS.indexOf(first)+i)%4],call:parse(s)}));
 const seat=SEATS[(SEATS.indexOf(first)+auction.length)%4];
 const hand:Card[]=holding.split('.').flatMap((p,i)=>[...p.replace('-','')].map(s=>{const suit=(['S','H','D','C'] as Suit[])[i],rank='23456789TJQKA'.indexOf(s)+2;return {id:`${suit}${rank}`,suit,rank};}));
 expect(hand).toHaveLength(13);
 return {phase:'auction',board:1,vulnerability:'None',seat,actingSeat:seat,auction,hand,legalCalls:legalCalls(auction,seat)};
}
const internal=(room:LanRoom)=>room as unknown as {game:GameState;revision:number;pendingRobot?:unknown;biddingFailure?:unknown};
const ok=(r:RoomResponse)=>{if(!r.ok)throw Error(`${r.code}:${r.message}`);return r;};
function gameAt(obs:BiddingObservation,system:BiddingSystem) {
 const hands=Object.fromEntries(SEATS.map(s=>[s,[]])) as unknown as Hands;
 hands[obs.seat]=structuredClone(obs.hand);
 const ids=new Set(obs.hand.map(c=>c.id)),padding=deck().filter(c=>!ids.has(c.id));
 for(const s of SEATS)if(s!==obs.seat)hands[s]=padding.splice(0,13);
 let game=newGameFromDeal(obs.board,'existing-protocol/padding-not-model-input',hands,obs.auction[0]?.seat??obs.seat,obs.vulnerability);
 game={...game,biddingSystem:system,agreementVersion:agreementVersionFor(system)};
 for(const e of obs.auction)game=applyAction(game,{kind:'call',seat:e.seat,call:e.call});
 expect(observe(game)).toEqual(obs);return game;
}
async function bothEntries(obs:BiddingObservation,system:BiddingSystem) {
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
   expect(local.bidTrace?.loadedWeightsSHA256).toBe(sha);
   expect(local.bidTrace).toEqual(getSLModelState().lastBid);
   expect(getSLModelState().appliedBids).toBe(count+1);
  }else{expect(local.bidTrace).toBeNull();expect(getSLModelState().appliedBids).toBe(count);}
  return {call,localTrace:local.bidTrace,lanCall:internal(room).game.auction.at(-1)!.call,parity:true};
 }finally{room.dispose();}
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
function assertActualPromises(obs:BiddingObservation,meaning:ReturnType<typeof publicCallMeaningAt>,id:string) {
 const {hcp,lengths}=evaluateHand(obs.hand);
 if(meaning.hcpRange){expect(hcp,`${id} HCP minimum`).toBeGreaterThanOrEqual(meaning.hcpRange.min);expect(hcp,`${id} HCP maximum`).toBeLessThanOrEqual(meaning.hcpRange.max);}
 for(const suit of ['S','H','D','C'] as Suit[])expect(lengths[suit],`${id} promised ${suit}`).toBeGreaterThanOrEqual(meaning.suitMinimums[suit]??0);
 for(const source of meaning.stopperSources.filter(s=>s.seat===obs.seat)){
  const ranks=obs.hand.filter(c=>c.suit===source.suit).map(c=>c.rank);
  expect(ranks.includes(14)||ranks.includes(13)&&ranks.length>=2||ranks.includes(12)&&ranks.length>=3,`${id} own ${source.suit} stopper`).toBe(true);
 }
}

it('records actual default-weight selection, FSF answers, persistent GF, and unchanged control entries',async()=>{
 vi.stubGlobal('localStorage',{getItem:()=>null,setItem:()=>{}});
 vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>new Response(new Uint8Array(readFileSync(new URL('../public'+new URL(String(input),'http://local').pathname,import.meta.url)))));
 await setSLProfile('seed101-epoch08');await previousSetProfile('seed101-epoch08');
 expect(SL_PROFILES['seed101-epoch08'].weightsSHA256).toBe(sha);
 const rows=[
  {id:'7756-strong-selection',source:'bidding-v033-postfix-core.test.ts:55',prefix:'1C P 1H P 1S P',holding:'94.AJ72.A9.AJ962',expected:'2D',kind:'selection'},
  {id:'7756-followup',source:'bidding-v033-release7-core.test.ts:39',prefix:'1C P 1H P 1S P 2D P 2H P',holding:'94.AJ72.A9.AJ962',expected:'3NT',kind:'followup'},
  {id:'minimum-stopper-answer',source:'bidding-v033-readonly-fixes.test.ts:32',prefix:'P 1D P 1S P 2C P 2H P',holding:'K.AJ.K9863.QJT74',expected:'2NT',kind:'answer'},
  {id:'extra-stopper-answer',source:'bidding-v033-readonly-fixes.test.ts:31',prefix:'P 1D P 1S P 2C P 2H P',holding:'K.AJ.K9863.AQJT4',expected:'3NT',kind:'answer'},
  {id:'original-major-answer',source:'v035-root.test.ts:25',prefix:'P 1H P 1S P 2D P 3C P',holding:'42.AQJ9832.AK84.-',expected:'3H',kind:'answer'},
  {id:'4390-twelve-after-answer',source:'bidding-v033-final-core.test.ts:63',first:'S' as Seat,prefix:'P 1D P 1H P 1S P 2C P 2S P',holding:'KT.AJ87.64.A9543',kind:'followup'},
  {id:'passed-inquiry-answer',source:'v035-stack-risk-semantics.test.ts:147 topology; readonly minimum answer holding',prefix:'P P 1D P 1S P 2C P 2H P',holding:'K.AJ.K9863.QJT74',kind:'answer'},
  {id:'one-level-platform-natural-alternative',source:'bidding-v033-final-core.test.ts:65 (7453/7)',first:'E' as Seat,prefix:'1C P 1D P 1H P',holding:'Q.J43.KQJ983.KJ2',expected:'3D',kind:'alternative'},
  {id:'one-level-inquiry-answer',source:'compact-presentation.test.ts:104 topology with archived7756 holding',prefix:'1C P 1D P 1H P 1S P',holding:'94.AJ72.A9.AJ962',kind:'answer'},
  {id:'passed-active-inquiry-platform',source:'4390 twelve-point holding and topology with responder prior Pass',first:'E' as Seat,prefix:'P P 1D P 1H P 1S P',holding:'KT.AJ87.64.A9543',kind:'passed-platform'},
  {id:'doubled-inquiry-answer',source:'minimum-stopper-answer topology; final opponent Pass -> X',prefix:'P 1D P 1S P 2C P 2H X',holding:'K.AJ.K9863.QJT74',expected:'2NT',kind:'answer'},
  {id:'doubled-natural-answer-followup',source:'4390-twelve-after-answer topology; final opponent Pass -> X',first:'S' as Seat,prefix:'P 1D P 1H P 1S P 2C P 2S X',holding:'KT.AJ87.64.A9543',kind:'followup'},
  {id:'old-eleven-point-inquiry-avoided',source:'bidding-v03-semantics.test.ts:75 exact shape/HCP generator [5,2,4,2]/11',prefix:'1H P 1S P 2C P',holding:'T9876.T9.AT98.AK',kind:'avoid'},
  {id:'audit-four-four-opener-truthful-fallback',source:'Bounded source-audit counterexample on existing7756 public prefix; one illustrative hand, not a complete mother deal',prefix:'1C P 1H P 1S P 2D P',holding:'KJ32.82.432.AKJ2',kind:'answer'},
  {id:'audit-forced-cheapest-three-nt',source:'Bounded source-audit counterexample on v035 original-major FSF prefix; one illustrative hand, not a complete mother deal',prefix:'1H P 1S P 2D P 3C P',holding:'K2.AQ983.QT84.K2',expected:'3NT',kind:'answer'},
 ];
 const results:unknown[]=[];
 for(const row of rows) {
  const obs=position(row.prefix,row.holding,row.first),before=analyzeAuctionSemantics(obs.auction,obs.seat,'two-over-one');
  if(!['selection','avoid','alternative','passed-platform'].includes(row.kind))expect(before.forcing, row.id).toBe('game');
  const selected=await bothEntries(obs,'two-over-one');
  if(row.expected)expect(selected.call,row.id).toEqual(parse(row.expected));
  expect(selected.call.kind,row.id).not.toBe('pass');
  const auction=[...obs.auction,{seat:obs.seat,call:selected.call}],meaning=publicCallMeaningAt(auction,obs.auction.length,'two-over-one');
  const presentation=presentCall(obs.auction,obs.seat,selected.call,'two-over-one');
  const hint=describeCall(obs.auction,obs.seat,selected.call,'two-over-one');
  let knownBaselineMismatch:unknown;
  if(row.kind==='alternative'){
   const baseline=await previousSuggest(obs,{system:'two-over-one',allowLookahead:false});
   const oldMeaning=previousMeaning([...obs.auction,{seat:obs.seat,call:baseline.call}],obs.auction.length,'two-over-one');
   expect(selected.call).toEqual(baseline.call);expect(meaning).toEqual(oldMeaning);
   knownBaselineMismatch={scope:'Unchanged archived7453 natural 3D choice; outside new artificial FSF contract',actualHcp:evaluateHand(obs.hand).hcp,meaningHcp:meaning.hcpRange,baselineCall:baseline.call,baselineMeaning:oldMeaning};
   mkdirSync(directory,{recursive:true});writeFileSync(`${directory}/independent-known-baseline-diagnostic.json`,JSON.stringify(knownBaselineMismatch,null,2)+'\n');
  }else assertActualPromises(obs,meaning,row.id);
  const merged=publicPlayerConstraints(auction,obs.seat,'two-over-one');
  expect(merged.hcpRange,`${row.id} merged HCP range exists`).toBeDefined();
  if(!merged.hcpRange)throw Error(`${row.id}: missing merged HCP range`);
  expect(merged.hcpRange.min,`${row.id} merged range`).toBeLessThanOrEqual(merged.hcpRange.max);
  if(row.kind==='avoid')expect(meaning.role).not.toBe('fourth-suit');
  if(row.kind==='selection'){
   expect(meaning).toMatchObject({role:'fourth-suit',artificial:true,forcing:'game'});
   const asked=selected.call.kind==='bid'?selected.call.strain as Suit:'D';
   expect(meaning.suitMinimum).toBeUndefined();expect(meaning.suitMinimums?.[asked]).toBeUndefined();
   expect(naturalSuitMinimum(auction,obs.seat,asked,'two-over-one')).toBe(0);
   expect(presentation).toMatch(/逼局|逼叫.*局/);expect(hint).toMatch(/逼局|逼叫.*局/);
  }
  if(['minimum-stopper-answer','original-major-answer'].includes(row.id))expect(analyzeAuctionSemantics([...auction,{seat:SEATS[(SEATS.indexOf(obs.seat)+1)%4],call:parse('P')}],SEATS[(SEATS.indexOf(obs.seat)+2)%4],'two-over-one').forcing).toBe('game');
  results.push({...row,...selected,before,meaning,merged,presentation,hint,...(knownBaselineMismatch?{knownBaselineMismatch}:{})});
 }
 const controls=[
  {id:'sayc-fourth-suit',system:'sayc' as const,prefix:'1C P 1H P 1S P',holding:'94.AJ72.A9.AJ962',source:'7756'},
  {id:'drury-third-seat',system:'two-over-one' as const,prefix:'P P 1S P',holding:'KQ4.J83.A65.9872',source:'v340-phase1-bidding.test.ts:67'},
  {id:'drury-fourth-seat',system:'two-over-one' as const,prefix:'P P P 1S P',holding:'KQ4.J83.A65.9872',source:'v340-phase1-bidding.test.ts:68'},
  {id:'precision-strong-club',system:'precision' as const,prefix:'',holding:'AQJ2.KQ3.A842.76',source:'v340-phase1-bidding.test.ts:89'},
 ];
 for(const row of controls){
  const obs=position(row.prefix,row.holding),selected=await bothEntries(obs,row.system),baseline=await previousSuggest(obs,{system:row.system,allowLookahead:false});
  expect(sameCall(selected.call,baseline.call),row.id).toBe(true);
  const a=[...obs.auction,{seat:obs.seat,call:selected.call}],meaning=publicCallMeaningAt(a,obs.auction.length,row.system);
  assertActualPromises(obs,meaning,row.id);
  expect(meaning).toEqual(previousMeaning(a,obs.auction.length,row.system));
  results.push({...row,...selected,baselineCall:baseline.call,baselineTrace:baseline.trace,meaning});
 }
 const penalty=position('1S P 1NT','KQ4.J83.A65.9872'),pa=[...penalty.auction,{seat:penalty.seat,call:parse('X')}];
 expect(publicCallMeaningAt(pa,pa.length-1,'two-over-one')).toEqual(previousMeaning(pa,pa.length-1,'two-over-one'));
 for(const prefix of ['1C P 1H P 1S P 2D P 3NT P','1C P 1H P 1S P 2D P 4H P']){
  const obs=position(prefix,'94.AJ72.A9.AJ962');
  expect(analyzeAuctionSemantics(obs.auction,obs.seat,'two-over-one')).toMatchObject({forcing:'none',mustBid:false});
 }
 const actualWeights=readFileSync('public/models/sl/seed101-epoch08/sl.bin');
 expect(createHash('sha256').update(actualWeights).digest('hex')).toBe(sha);
 mkdirSync(directory,{recursive:true});
 writeFileSync(`${directory}/independent-actual-entry.json`,JSON.stringify({valid:true,scope:'Archived protocol fixtures and topology variants only. Actual default model dispatch plus local controller/LAN authority; padding hands are not model inputs. No complete new mother deal, training, DDS, full games, or playing strength claim.',newMotherDeals:0,training:0,productionEditedByThisAudit:false,weightsSHA256:createHash('sha256').update(actualWeights).digest('hex'),results,penaltyMeaning:publicCallMeaningAt(pa,pa.length-1,'two-over-one')},null,2)+'\n');
},180000);

it('checks passed/one-level public meanings and retains earlier competitive convention priority',()=>{
 const meanings:unknown[]=[];
 for(const prefix of ['1C P 1H P 1S P 2D','P P 1C P 1H P 1S P 2D','1C P 1D P 1H P 1S','P P 1C P 1D P 1H P 1S']){
  const obs=position(prefix,'94.AJ72.A9.AJ962'),index=obs.auction.length-1,e=obs.auction[index],m=publicCallMeaningAt(obs.auction,index,'two-over-one');
  expect(m,prefix).toMatchObject({role:'fourth-suit',artificial:true,forcing:'game',suitMinimums:{}});
  expect(m.suitMinimum).toBeUndefined();
  const merged=publicPlayerConstraints(obs.auction,e.seat,'two-over-one');
  expect(merged.hcpRange,`${prefix} merged HCP range exists`).toBeDefined();
  if(!merged.hcpRange)throw Error(`${prefix}: missing merged HCP range`);
  expect(merged.hcpRange.min,`${prefix} merged range`).toBeLessThanOrEqual(merged.hcpRange.max);
  expect(presentCall(obs.auction.slice(0,index),e.seat,e.call,'two-over-one')).toMatch(/逼局|逼叫.*局/);
  expect(analyzeAuctionSemantics(obs.auction,SEATS[(SEATS.indexOf(e.seat)+2)%4],'two-over-one')).toMatchObject({forcing:'game',mustBid:true,currentContractArtificial:true});
  meanings.push({prefix,meaning:m,merged});
 }
 for(const prefix of ['1C 1D 1H P 1S P 2D','1C X 1H P 1S P 2D']){
  const obs=position(prefix,'94.AJ72.A9.AJ962'),index=obs.auction.length-1;
  expect(publicCallMeaningAt(obs.auction,index,'two-over-one'),prefix).toEqual(previousMeaning(obs.auction,index,'two-over-one'));
  meanings.push({prefix,meaning:publicCallMeaningAt(obs.auction,index,'two-over-one'),sameAsV350:true});
 }
 mkdirSync(directory,{recursive:true});writeFileSync(`${directory}/independent-public-boundaries.json`,JSON.stringify({valid:true,realModelCalls:0,source:'Existing compact-presentation/stack-risk and fourth-suit topology variants. Public meanings only; no private hand used to infer meaning.',meanings},null,2)+'\n');
});
