import { describe,expect,it } from 'vitest';
import { LESSONS,PILOT_IDS } from '../src/tutorial/catalog';
import { answerQuestion,decodeProgress,emptyProgress,useQuestionHint } from '../src/tutorial/progress';
import { learnerTurn,practiceRobotCard,restorePractice,startPractice } from '../src/tutorial/practice';
import { playCard,assertGameIntegrity } from '../src/core/game';
import { legalCards } from '../src/core/play';
import { orderedOptions } from '../src/tutorial/question';
describe('isolated tutorial foundation',()=>{
 it('six pilots have complete legal 52-card practical play',()=>{
  for(const id of PILOT_IDS){const l=LESSONS.find(x=>x.id===id)!;expect(l,id).toBeDefined();expect(l.exercises).toHaveLength(4);
   let game=startPractice(l.practice);for(let i=0;i<52;i++){const chosen=learnerTurn(game,l.practice)?legalCards(game.hands[game.turn],game.currentTrick)[0].id:practiceRobotCard(game);game=playCard(game,game.turn,chosen);assertGameIntegrity(game);}expect(game.phase).toBe('complete');
  }
 });
 it('hints survive refresh and do not count as first independent success',()=>{let p=useQuestionHint(emptyProgress(),'b03-ex1',1);p=decodeProgress(JSON.stringify(p));p=answerQuestion(p,'b03-ex1','a0',true,0);expect(p.answers['b03-ex1']).toMatchObject({correct:true,firstCorrect:false,attempts:1,hintsUsed:1});});
 it('wrong first answer remains in review after a successful retry',()=>{let p=answerQuestion(emptyProgress(),'p01-ex1','a1',false,0);p=answerQuestion(p,'p01-ex1','a0',true,0);expect(decodeProgress(JSON.stringify(p)).answers['p01-ex1']).toMatchObject({correct:true,firstCorrect:false,attempts:2});});
 it('invalid saved learning actions stop at the last legal prefix',()=>{const practice=LESSONS.find(l=>l.id==='p01')!.practice;const start=startPractice(practice);const good=legalCards(start.hands[start.turn],start.currentTrick)[0].id;const result=restorePractice(practice,[good,good]);expect(result.actions.length).toBe(start.actions.length+1);assertGameIntegrity(result);});
 it('unrecognized or malicious storage is rejected without touching game data',()=>{expect(decodeProgress('{broken')).toEqual(emptyProgress());expect(decodeProgress('{"version":9}')).toEqual(emptyProgress());expect(decodeProgress('{"version":1,"playActions":{"p01":["__proto__"]}}').playActions).toEqual({});});
 it('does not accept object prototype names as question identifiers',()=>{const p=decodeProgress('{"version":1,"answers":{"__proto__":{"selected":"a0","attempts":1,"correct":true,"firstCorrect":true,"hintsUsed":0}}}');expect(Object.getPrototypeOf(p.answers)).toBe(Object.prototype);expect(Object.keys(p.answers)).toEqual([]);});
 it('stable option order avoids always displaying the authored correct option first',()=>{const questions=LESSONS.flatMap(l=>l.exercises);expect(new Set(questions.map(q=>orderedOptions(q).findIndex(o=>q.correct.includes(o.id)))).size).toBeGreaterThan(1);for(const q of questions){expect(orderedOptions(q)).toEqual(orderedOptions(q));expect(orderedOptions(q).map(o=>o.id).sort()).toEqual(q.options.map(o=>o.id).sort());}});
});
