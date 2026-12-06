/** Existing public contexts only. Padding hands are never model inputs. */
import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { LanRoom } from '../src/online/room';
import { LAN_SUPPORTED_AGREEMENTS, createJoinNonce, type RoomResponse } from '../src/online/protocol';
import { applyAction, newGameFromDeal } from '../src/core/game';
import { deck } from '../src/core/deal';
import { SEATS, type Hands, type GameState, type Seat, type Call, type Suit } from '../src/core/types';
import { legalCalls } from '../src/core/auction';
import { observe, type BiddingObservation } from '../src/ai/observation';
import { agreementVersionFor, suggestSystemBid } from '../src/ai/bid-strategy';
import { robotStepWithAdvisor } from '../src/controller/robot';
import { getSLModelState, setSLProfile, SL_PROFILES, type SLBidTrace } from '../src/ai/neural/browser-model';
import * as lan from '../src/ai/lan-bidding';
import type { BiddingSystem } from '../src/ai/systems';
import { parseAuction } from './fixtures/android-stack-incident';
import { useGame } from '../src/controller/store';
import { emptySession } from '../src/persistence/session';
import * as strategy from '../src/ai/bid-strategy';

const directory = 'artifacts/v340-sequential-20261110/phase1';
const evidence = JSON.parse(readFileSync(`${directory}/existing-fixed33.json`, 'utf8'));
const fixed = evidence.rows.filter((row: any) => row.system === 'sayc') as {pointId:string;frozenObservation:BiddingObservation}[];
const internal = (room: LanRoom) => room as unknown as { game: GameState; revision: number; pendingRobot?: unknown; biddingFailure?: unknown };
const ok = (r: RoomResponse) => { if (!r.ok) throw Error(`${r.code}:${r.message}`); return r; };
const settle = async () => { for (let i=0; i<18; i++) await Promise.resolve(); };
const waitDone = async (room: LanRoom) => { for (let i=0; i<1000 && internal(room).pendingRobot; i++) await new Promise(resolve=>setTimeout(resolve,1)); expect(internal(room).pendingRobot).toBeUndefined(); };
function gameAt(obs:BiddingObservation, system:BiddingSystem) {
 const hands=Object.fromEntries(SEATS.map(seat=>[seat,[]])) as unknown as Hands;
 hands[obs.seat]=structuredClone(obs.hand);
 const own=new Set(obs.hand.map(c=>c.id)), padding=deck().filter(c=>!own.has(c.id));
 for(const seat of SEATS) if(seat!==obs.seat) hands[seat]=padding.splice(0,13);
 let game=newGameFromDeal(obs.board,'archived-public-context/padding-only',hands,obs.auction[0]?.seat??obs.seat,obs.vulnerability);
 game={...game,biddingSystem:system,agreementVersion:agreementVersionFor(system)};
 for(const entry of obs.auction) game=applyAction(game,{kind:'call',seat:entry.seat,call:entry.call});
 expect(observe(game)).toEqual(obs);
 return game;
}
function setup(obs=fixed[0].frozenObservation,system:BiddingSystem='two-over-one') {
 let time=0;
 const room=new LanRoom({biddingSystem:system,now:()=>time,timeoutMs:100});
 const human=SEATS[(SEATS.indexOf(obs.seat)+1)%4];
 const request=(payload:object)=>room.request({...payload,supportedAgreements:LAN_SUPPORTED_AGREEMENTS});
 const token=ok(request({kind:'join',roomCode:room.roomCode,seat:human,nonce:createJoinNonce()})).token!;
 let serial=0;
 const action=(action:object)=>ok(request({kind:'action',token,id:`x${serial++}`,revision:internal(room).revision,action}));
 action({kind:'ready',ready:true});action({kind:'startWithRobots'});
 internal(room).game=gameAt(obs,system);
 return {room,token,human,request,poll:()=>ok(request({kind:'poll',token})).snapshot,time:(n:number)=>{time=n;}};
}
function fileFetch() {
 vi.stubGlobal('fetch',async(input:RequestInfo|URL)=>new Response(new Uint8Array(readFileSync(new URL('../public'+new URL(String(input),'http://localhost/').pathname,import.meta.url)))));
}
function known(prefix:string, holding:string):BiddingObservation {
 const auction=parseAuction(prefix),seat=SEATS[auction.length%4];
 const hand=holding.split('.').flatMap((part,i)=>[...part].map(symbol=>{const suit=(['S','H','D','C'] as Suit[])[i],rank='23456789TJQKA'.indexOf(symbol)+2;return {suit,rank,id:`${suit}${rank}`};}));
 return {phase:'auction',board:1,seat,actingSeat:seat,vulnerability:'None',hand,auction,legalCalls:legalCalls(auction,seat)};
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

it('records real local-controller/host-poll parity on fixed 33, both profiles and natural systems',async()=>{
 const output=`${directory}/real-entry-parity.json`;
 if(existsSync(output)) throw Error('Preserve completed parity evidence; do not repeat real queries');
 fileFetch(); expect(fixed).toHaveLength(33);
 const results:unknown[]=[];
 const extra=[{pointId:'existing-drury-third-seat',frozenObservation:known('P P 1S P','KQ4.J83.A65.9872')},
 {pointId:'existing-drury-fourth-seat',frozenObservation:known('P P P 1S P','KQ4.J83.A65.9872')}];
 for(const profile of ['seed101-epoch08','original-sl'] as const){
  await setSLProfile(profile);
  for(const row of [...fixed,...extra]) for(const system of ['sayc','two-over-one'] as const){
   const table=setup(row.frozenObservation,system),before=internal(table.room).game;
   const count=getSLModelState().appliedBids;
   const local=await robotStepWithAdvisor(before,system,'challenge',{advise:async()=>{throw Error('No play permitted');}},false,true);
   expect(getSLModelState().appliedBids).toBe(count);
   table.poll();await waitDone(table.room);
   expect(internal(table.room).biddingFailure).toBeUndefined();
   expect(internal(table.room).game).toEqual(local.game);
   const trace=getSLModelState().lastBid!;
   expect(trace).toEqual(local.bidTrace);
   expect(trace.loadedWeightsSHA256).toBe(SL_PROFILES[profile].weightsSHA256);
   expect(trace.execution?.agreementVersion).toBe(agreementVersionFor(system));
   expect(getSLModelState().appliedBids).toBe(count+1);
   results.push({pointId:row.pointId,profile,system,localCall:local.game.auction.at(-1)?.call,lanCall:internal(table.room).game.auction.at(-1)?.call,localTrace:local.bidTrace,lanTrace:trace,equal:true,localEntry:'robotStepWithAdvisor',lanEntry:'LanRoom.request(poll)/advanceRobot/chooseLanBid/suggestSystemBid'});
   table.room.dispose();
  }
 }
 const precision=known('','AQJ2.KQ3.A842.76');
 const fetchSpy=vi.spyOn(globalThis,'fetch');
 const table=setup(precision,'precision'),before=internal(table.room).game,count=getSLModelState().appliedBids;
 const local=await robotStepWithAdvisor(before,'precision','challenge',{advise:async()=>{throw Error('No play');}},false,true);
 table.poll();await waitDone(table.room);
 expect(internal(table.room).game).toEqual(local.game);expect(local.bidTrace).toBeNull();expect(fetchSpy).not.toHaveBeenCalled();expect(getSLModelState().appliedBids).toBe(count);
 results.push({pointId:'existing-precision-strong-club',system:'precision',localCall:local.game.auction.at(-1)?.call,lanCall:internal(table.room).game.auction.at(-1)?.call,equal:true,naturalModelCalls:0});table.room.dispose();
 writeFileSync(output,JSON.stringify({valid:true,fixedContexts:33,existingDruryContexts:2,profiles:2,naturalSystems:2,realNaturalCallsPerEntry:140,precisionCases:1,newMotherDeals:0,training:0,inputSHA256:createHash('sha256').update(readFileSync(`${directory}/existing-fixed33.json`)).digest('hex'),results},null,2)+'\n');
},180000);

it('fences duplicate, canceled, stale and failed host selections without a guessed bid or applied trace',async()=>{
 const calls:{resolve:(value:{call:Call;trace:SLBidTrace|null})=>void;reject:(e:Error)=>void}[]=[];
 const spy=vi.spyOn(lan,'chooseLanBid').mockImplementation(()=>new Promise((resolve,reject)=>calls.push({resolve,reject})));
 const table=setup(),before=internal(table.room).game,rev=internal(table.room).revision,count=getSLModelState().appliedBids;
 for(let n=0;n<8;n++)table.poll();await settle();expect(spy).toHaveBeenCalledTimes(1);expect(internal(table.room).revision).toBe(rev);
 const disconnected=ok(table.request({kind:'leave',token:table.token})).snapshot;
 expect(disconnected.status).toBe('paused');expect(disconnected.pauseReason).toBeUndefined();
 ok(table.request({kind:'resume',token:table.token}));table.poll();await settle();expect(calls).toHaveLength(2);
 calls[0].resolve({call:{kind:'pass'},trace:null});await settle();expect(internal(table.room).game).toBe(before);
 table.poll();await settle();expect(calls).toHaveLength(2);
 calls[1].resolve({call:{kind:'pass'},trace:null});await settle();expect(internal(table.room).game.actions).toHaveLength(before.actions.length+1);expect(getSLModelState().appliedBids).toBe(count);table.room.dispose();
 for(const mode of ['failure','illegal','revision','expiry','dispose'] as const){
  const item=setup(),game=internal(item.room).game;item.poll();await settle();const pending=calls.at(-1)!;
  if(mode==='revision')internal(item.room).revision++;
  if(mode==='expiry')item.time(101);
  if(mode==='dispose')item.room.dispose();
  if(mode==='illegal')pending.resolve({call:{kind:'bid',level:0,strain:'NT'},trace:null});else pending.reject(Error('mock model load failed with private details'));
  await settle();expect(internal(item.room).game).toBe(game);expect(getSLModelState().appliedBids).toBe(count);
  if(mode==='failure'||mode==='illegal'){
   const snapshot=item.poll();expect(snapshot.status).toBe('paused');expect(snapshot.pauseReason).toBe('bidding-unavailable');
   expect(Object.values(snapshot.seats)).not.toContain('disconnected');expect(snapshot).not.toHaveProperty('biddingFailure');
   const publicText=JSON.stringify(snapshot);
   for(const hidden of ['private details','BID_SELECTION_FAILED','ILLEGAL_BID','loadedWeightsSHA256','profileId','baselineCall','execution'])expect(publicText).not.toContain(hidden);
   expect(item.request({kind:'action',token:item.token,id:'paused-attempt',revision:snapshot.revision,action:{kind:'call',call:{kind:'pass'}}}))
    .toMatchObject({ok:false,code:'ROOM_PAUSED',message:'机器人暂时无法叫牌，牌局已暂停。请重新建房。'});
   expect(internal(item.room).biddingFailure).toMatchObject({board:game.board,code:mode==='illegal'?'ILLEGAL_BID':'BID_SELECTION_FAILED'});
   const attempts=calls.length;for(let n=0;n<5;n++)item.poll();await settle();expect(calls).toHaveLength(attempts);
  } else expect(internal(item.room).biddingFailure).toBeUndefined();
  item.room.dispose();
 }
});

it('records the local table trace only after its authoritative save accepts the pending position',async()=>{
 const before=gameAt(fixed[0].frozenObservation,'two-over-one');
 expect(before.turn).not.toBe('S');
 const trace:SLBidTrace={profileId:'original-sl',loadedWeightsSHA256:SL_PROFILES['original-sl'].weightsSHA256,
 route:'sl-legal',board:before.board,seat:before.turn,historyLength:before.auction.length,action:0,rawTopAction:0,call:{kind:'pass'},baselineCall:{kind:'pass'}};
 let resolve!:(value:{call:Call;trace:SLBidTrace|null})=>void;
 const select=vi.spyOn(strategy,'suggestSystemBid').mockImplementation(()=>new Promise(r=>{resolve=r;}));
 useGame.getState().setPaused(true);
 useGame.setState({...emptySession(),game:before,gameSystem:'two-over-one',paused:false,thinking:false,activeMatch:null,pendingRobotClaim:null});
 const count=getSLModelState().appliedBids;
 const pending=useGame.getState().stepAI();await settle();
 useGame.getState().setPaused(true);resolve({call:{kind:'pass'},trace});await pending;
 expect(useGame.getState().game).toBe(before);expect(getSLModelState().appliedBids).toBe(count);
 useGame.getState().setPaused(false);
 const accepted=useGame.getState().stepAI();await settle();resolve({call:{kind:'pass'},trace});await accepted;
 expect(useGame.getState().game?.actions).toHaveLength(before.actions.length+1);expect(getSLModelState().appliedBids).toBe(count+1);expect(select).toHaveBeenCalledTimes(2);
 useGame.getState().setPaused(true);
 useGame.setState({game:null,activeMatch:null});
});
