import { applyCall, controllerFor, newGameFromDeal, playCard } from '../core/game';
import { SEATS, sideOf, type Call, type GameState, type Hands, type Seat } from '../core/types';
import { observe } from '../ai/observation';
import { chooseBaseCard } from '../ai/playing';
import { parseHolding } from './teaching-deal';
import type { TutorialPractice } from './types';
export function tutorialCall(token:string):Call {
 const value=token.toUpperCase();if(value==='P'||value==='PASS')return{kind:'pass'};if(value==='X')return{kind:'double'};if(value==='XX')return{kind:'redouble'};
 const match=/^([1-7])(NT|[CDHS])$/.exec(value);if(!match)throw Error(`Invalid tutorial call: ${token}`);
 return {kind:'bid',level:Number(match[1]),strain:match[2] as 'NT'|'C'|'D'|'H'|'S'};
}
export function startPractice(practice:TutorialPractice):GameState {
 const hands=Object.fromEntries(SEATS.map(seat=>[seat,parseHolding(practice.hands[seat])])) as Hands;
 let game=newGameFromDeal(1,`teaching:${practice.id}`,hands,practice.dealer,practice.vulnerability);
 for(const token of practice.auction)game=applyCall(game,game.turn,tutorialCall(token));
 if(game.phase!=='play')throw Error(`Teaching practice requires a complete contract: ${practice.id}`);
 return {...game,biddingSystem:'sayc',agreementVersion:'tutorial-sayc-v1'};
}
export function restorePractice(practice:TutorialPractice,actions:string[]=[]):GameState {
 let game=startPractice(practice);
 for(const id of actions){try{game=playCard(game,game.turn,id);}catch{break;}}
 return game;
}
export function learnerSeat(game:GameState,practice:TutorialPractice):Seat {
 if(game.contract&&sideOf(game.contract.declarer)===practice.playerSide)return game.contract.declarer;
 return practice.playerSide==='NS'?'S':'E';
}
export const learnerTurn=(game:GameState,practice:TutorialPractice)=>game.phase==='play'&&controllerFor(game)===learnerSeat(game,practice);
/** Tutorial-only bounded safety opponent; no model, DDS, hidden hand or production setting changes. */
export function practiceRobotCard(game:GameState):string {
 const obs=observe(game);if(obs.phase!=='play')throw Error('Expected play');return chooseBaseCard(obs,'sayc');
}
export const practicePlays=(game:GameState)=>game.actions.flatMap(action=>action.kind==='play'?[action.cardId]:[]);
