import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { newGame, newGameFromDeal, applyCall, playCard, toRecord } from '../src/core/game';
import { legalCards } from '../src/core/play';
import { PASS } from '../src/core/types';
import { openDocument, tryCard } from '../src/analysis/model';
import { emptySession, encodeSession } from '../src/persistence/session';
import { emptyProgress, TUTORIAL_STORAGE_KEY } from '../src/tutorial/progress';
import { validateMatch, type Match } from '../src/match/engine';

it('prepares reproducible UI migration fixtures using existing example hands, without robot inference', () => {
  const hands = newGame(1, 'v03-example-nt').initialHands;
  const make = (seed: string) => newGameFromDeal(1, seed, hands, 'N', 'None');
  const archived = Array.from({ length: 12 }, (_, index) => {
    let game = make(`v370-existing-example-${index}`);
    for (let i=0;i<4;i++) game=applyCall(game,game.turn,PASS);
    const doc = openDocument(game, `旧版分析 ${index+1}`);
    return index === 0 ? tryCard(doc, hands[doc.analysisContract!.leader][0].id, 'legacy-trial') : doc;
  });
  let complete = make('v370-existing-complete');
  complete=applyCall(complete,complete.turn,{kind:'bid',level:1,strain:'NT'});
  for(let i=0;i<3;i++) complete=applyCall(complete,complete.turn,PASS);
  while(complete.phase==='play') complete=playCard(complete,complete.turn,legalCards(complete.hands[complete.turn],complete.currentTrick)[0].id);
  const now='2026-11-15T10:00:00.000Z';
  const match=validateMatch({version:1,id:'qa-old-match',legacy:true,softwareVersion:'3.6.6',mode:'total',boardCount:1,assisted:true,status:'completed',createdAt:now,updatedAt:now,seed:complete.seed,currentBoard:1,config:{biddingSystem:'sayc',playStrength:'challenge'},boards:[{number:1,main:toRecord(complete),reference:null,scoreNS:null,referenceScoreNS:null,difference:null,imps:null}],totalScore:0,totalImps:0,completedBoards:0} as Match);
  const deals=Array.from({length:50},(_,i)=>({id:`old-deal-${i}`,name:`旧版手牌 ${i+1}`,hands,dealer:'N',vulnerability:'None'}));
  const progress={...emptyProgress(),lessonId:'b01',step:2};
  const fixture={hands,completedRecord:toRecord(complete),legacyMatch:match,
    activeSession:encodeSession({...emptySession(),game:make('v370-existing-active')}),
    legacyStorage:{'bridgelab.analysis.archive.v3.6':JSON.stringify(archived),
      'bridgelab.analysis.workspace.v3.6':JSON.stringify(archived[0]),
      'bridgelab.deal-editor.library.v3.6':JSON.stringify({version:1,deals}),
      'bridgelab.session.v3.6':encodeSession({...emptySession(),game:complete}),
      [TUTORIAL_STORAGE_KEY]:JSON.stringify(progress)}};
  const file=path.resolve('artifacts/v370-library/QA_FIXTURES.json');fs.mkdirSync(path.dirname(file),{recursive:true});
  const raw=JSON.stringify(fixture,null,2)+'\n'; if(fs.existsSync(file)) expect(fs.readFileSync(file,'utf8')).toBe(raw); else fs.writeFileSync(file,raw,{flag:'wx'});
  expect(archived).toHaveLength(12);expect(deals).toHaveLength(50);expect(complete.phase).toBe('complete');
});
