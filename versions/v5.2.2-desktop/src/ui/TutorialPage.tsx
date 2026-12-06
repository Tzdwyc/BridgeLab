import { useEffect, useMemo, useRef, useState } from 'react';
import { LESSONS, lessonById } from '../tutorial/catalog';
import { answerQuestion, loadProgress, saveProgress, useQuestionHint, type TutorialProgress } from '../tutorial/progress';
import type { TutorialLesson, TutorialQuestion, TutorialView } from '../tutorial/types';
import { orderedOptions } from '../tutorial/question';
import { learnerSeat, learnerTurn, practicePlays, practiceRobotCard, restorePractice } from '../tutorial/practice';
import { parseHolding } from '../tutorial/teaching-deal';
import { playCard } from '../core/game';
import { SEATS, isVulnerable, type PlayedCard, type Seat } from '../core/types';
import { legalCards } from '../core/play';
import { CardHand, CurrentTrick, SeatStation, TableSurface } from './TableSurface';
import { ContractDisplay, SuitGlyph } from './SuitGlyph';
import { seatName } from './format';
import styles from './TutorialPage.module.css';

const stages=['读懂要点','跟着示范','自己试试','上桌练习','本课回顾'];
type Update=(change:(progress:TutorialProgress)=>TutorialProgress)=>void;
function Holding({text,label}:{text:string;label:string}) {
 let cards;try{cards=parseHolding(text);}catch{return <p>{text}</p>;}
 return <section className={styles.holding} aria-label={label}><strong>{label}</strong>{(['S','H','D','C'] as const).map(suit=><div key={suit}><SuitGlyph suit={suit}/><span>{cards.filter(c=>c.suit===suit).map(card=><b key={card.id}>{card.rank===14?'A':card.rank===13?'K':card.rank===12?'Q':card.rank===11?'J':card.rank===10?'10':card.rank}</b>)}{!cards.some(c=>c.suit===suit)&&'—'}</span></div>)}</section>;
}
function Position({view}:{view?:TutorialView}) {
 if(!view)return null;
 return <div className={styles.position}>
  {view.contract&&<p className={styles.contract}>{view.contract}</p>}
  {view.auction?.length ? <div className={styles.auction} aria-label="题目叫牌顺序">{view.auction.map((call,i)=><span key={i}>{call}</span>)}</div>:null}
  <div className={styles.holdings}>{view.hand&&<Holding text={view.hand} label={view.seat?`${seatName[view.seat]}家手牌`:'你的手牌'}/>} {view.dummy&&<Holding text={view.dummy} label="明手"/>}{view.hands&&SEATS.filter(seat=>view.hands?.[seat]).map(seat=><Holding key={seat} text={view.hands![seat]!} label={`${seatName[seat]}家`}/>)}</div>
  {view.played?.length ? <p>已出牌：{view.played.join('　')}</p>:null}{view.note&&<p className={styles.note}>{view.note}</p>}
 </div>;
}
function Question({question,progress,update,worked=false}:{question:TutorialQuestion;progress:TutorialProgress;update:Update;worked?:boolean}) {
 const answer=progress.answers[question.id],hints=answer?.hintsUsed??0;
 const selected=question.options.find(option=>option.id===answer?.selected);
 return <section className={styles.question} data-testid={`question-${question.id}`} data-correct={answer?.correct?'true':'false'}>
  <h3>{question.prompt}</h3><Position view={question.view}/>
  <div className={styles.options}>{orderedOptions(question).map(option=><button key={option.id} data-option={option.id} aria-pressed={answer?.selected===option.id} onClick={()=>update(p=>answerQuestion(p,question.id,option.id,question.correct.includes(option.id),hints))}>{option.label}</button>)}</div>
  {selected&&<div className={answer?.correct?styles.correct:styles.feedback} role="status"><strong>{answer?.correct?'这一步合理':'再想一想'}</strong><p>{selected.feedback}</p>{answer?.correct&&<p>{question.explanation}</p>}</div>}
  {hints>0&&<div className={styles.hints}>{question.hints.slice(0,hints).map((hint,i)=><p key={i}>{hint}</p>)}</div>}
  <div className={styles.questionActions}>{hints<question.hints.length&&<button onClick={()=>update(p=>useQuestionHint(p,question.id,hints+1))}>{hints?'再给一点线索':'给我一点线索'}</button>}{worked&&<button onClick={()=>update(p=>answerQuestion(p,question.id,question.correct[0],true,Math.max(1,hints)))}>展开示范</button>}</div>
 </section>;
}
function Practice({lesson,progress,update,onCollected}:{lesson:TutorialLesson;progress:TutorialProgress;update:Update;onCollected:(ready:boolean)=>void}) {
 const saved=progress.playActions[lesson.id]??[],savedKey=saved.join(',');
 const game=useMemo(()=>restorePractice(lesson.practice,saved),[lesson,savedKey]);
 const user=learnerSeat(game,lesson.practice),canPlay=learnerTurn(game,lesson.practice);
 const focused=lesson.practice.focus.every(q=>progress.answers[q.id]?.correct);
 const [held,setHeld]=useState<PlayedCard[]|null>(null),[message,setMessage]=useState(''),[showPoint,setShowPoint]=useState(false),[collectedCount,setCollectedCount]=useState(0);
 const count=practicePlays(game).length;
 useEffect(()=>{if(count>0&&count%4===0){setHeld(game.completedTricks.at(-1)?.plays??null);const timer=setTimeout(()=>{setHeld(null);setCollectedCount(count);},1000);return()=>clearTimeout(timer);}setHeld(null);},[count,lesson.id]);
 useEffect(()=>onCollected(game.phase==='complete'&&collectedCount===52),[game.phase,collectedCount,onCollected]);
 const apply=(id:string)=>{
  try{const next=playCard(game,game.turn,id);update(p=>({...p,playActions:{...p.playActions,[lesson.id]:practicePlays(next)}}));setMessage('');}
  catch{setMessage('手里有首引花色时，需要先跟这个花色。');}
 };
 useEffect(()=>{if(!focused||game.phase!=='play'||canPlay||held)return;const timer=setTimeout(()=>{try{apply(practiceRobotCard(game));}catch{setMessage('练习暂时无法继续，请重打本副。');}},400);return()=>clearTimeout(timer);},[game,focused,canPlay,held]);
 const rotation=(2-SEATS.indexOf(user)+4)%4;
 const position=(seat:Seat)=>SEATS[(SEATS.indexOf(seat)+rotation)%4];
 const at=(display:Seat)=>SEATS.find(seat=>position(seat)===display)!;
 const positionForSeat=Object.fromEntries(SEATS.map(seat=>[seat,position(seat)]));
 const legal=focused&&canPlay&&!held?legalCards(game.hands[game.turn],game.currentTrick).map(c=>c.id):[];
 const station=(seat:Seat)=>{
  const dummy=game.dummyRevealed&&game.contract?.dummy===seat;
  const visible=seat===user||dummy||game.phase==='complete';
  return <SeatStation seat={seat} position={position(seat)} active={game.phase==='play'&&game.turn===seat} detail={seat===user?'你':undefined} dummy={dummy} vulnerable={isVulnerable(game.vulnerability,seat)}>
   {visible&&<CardHand seat={seat} position={position(seat)} cards={game.hands[seat]} isDummy={dummy||position(seat)!=='S'} active={game.turn===seat&&canPlay} legalCardIds={game.turn===seat?legal:[]} onPlay={canPlay&&focused&&!held&&game.turn===seat?apply:undefined}/>}
  </SeatStation>;
 };
 return <div className={styles.practice} data-testid="tutorial-practice" data-play-count={count} data-complete={game.phase==='complete'?'true':'false'}>
  <h2>{lesson.practice.title}</h2><p>{lesson.practice.intro}</p>
  {!focused?<>{lesson.practice.focus.map(q=><Question key={q.id} question={q} progress={progress} update={update}/>)}</>:<>
   <div className={styles.practiceHeading}><span>你在{seatName[user]}家 · <ContractDisplay contract={game.contract}/></span><span role="status">{!held&&game.phase==='play'&&`${seatName[game.turn]}家${canPlay?'，请出牌':'出牌'}`}</span><span>南北 {game.tricksWon.NS}　东西 {game.tricksWon.EW}</span></div>
   <TableSurface testId="tutorial-table" phase={game.phase} board={game} positionForSeat={positionForSeat} north={station(at('N'))} west={station(at('W'))} east={station(at('E'))} south={station(at('S'))} center={<CurrentTrick plays={held??game.currentTrick} positionForSeat={positionForSeat}/>}/>
   {game.phase==='complete'&&!held&&<div className={styles.result} role="status"><strong>本副完成</strong><p>庄家取得 {game.result?.declarerTricks} 墩，定约目标 {(game.contract?.level??0)+6} 墩。</p><p>{lesson.practice.lessonPoint}</p></div>}
   {message&&<p role="alert">{message}</p>}
   <div className={styles.questionActions}><button onClick={()=>setShowPoint(!showPoint)}>本课提示</button><button onClick={()=>{setHeld(null);update(p=>({...p,playActions:{...p.playActions,[lesson.id]:[]}}));}}>重打本副</button></div>
   {showPoint&&<p className={styles.hints}>{lesson.practice.lessonPoint}</p>}
   <details><summary>本副叫牌记录</summary><div className={styles.auction}>{game.auction.map((entry,i)=><span key={i}>{seatName[entry.seat]} {lesson.practice.auction[i]}</span>)}</div></details>
  </>}
 </div>;
}
export default function TutorialPage({lessonId}:{lessonId?:string}) {
 const [progress,setProgress]=useState(loadProgress),[course,setCourse]=useState<'bidding'|'play'>('bidding'),[wrongOnly,setWrongOnly]=useState(false),[practiceCollected,setPracticeCollected]=useState(false);
 const lesson=lessonId?lessonById(lessonId):undefined;const heading=useRef<HTMLHeadingElement>(null);
 const update:Update=change=>setProgress(p=>{const next=change(p);saveProgress(next);return next;});
 useEffect(()=>{if(lesson&&progress.lessonId!==lesson.id)update(p=>({...p,lessonId:lesson.id,step:0,exercise:0}));},[lesson?.id]);
 useEffect(()=>{heading.current?.focus();const main=document.querySelector('main');if(main)main.scrollTop=0;},[lesson?.id,progress.step,progress.exercise]);
 const step=progress.lessonId===lesson?.id?progress.step:0;
 const currentExercise=lesson?.exercises[Math.min(progress.exercise,3)];
 const practiceDone=!!lesson&&restorePractice(lesson.practice,progress.playActions[lesson.id]??[]).phase==='complete';
 const ready=!!lesson&&(step===0||step===1&&!!progress.answers[lesson.example.id]?.correct||step===2&&lesson.exercises.every(q=>progress.answers[q.id]?.correct)||step===3&&practiceDone&&practiceCollected);
 const openLesson=(id:string,review=false)=>{const target=lessonById(id);if(target)update(p=>({...p,lessonId:id,step:review?2:p.lessonId===id?p.step:0,exercise:review?Math.max(0,target.exercises.findIndex(q=>(p.answers[q.id]?.attempts??0)>0&&!p.answers[q.id]?.firstCorrect)):p.lessonId===id?p.exercise:0}));location.hash=`/learn/${id}`;};
 const wrongIn=(l:TutorialLesson)=>l.exercises.some(q=>(progress.answers[q.id]?.attempts??0)>0&&!progress.answers[q.id]?.firstCorrect);
 const list=LESSONS.filter(l=>l.course===course&&(!wrongOnly||wrongIn(l)));
 const completed=LESSONS.filter(l=>l.course===course&&progress.completed.includes(l.id)).length;
 return <section className={styles.page} data-testid="tutorial-page">
  {!lesson?<>
   <a className={styles.back} href="#/home">← 单机游戏</a><div className={styles.title}><div><span className={styles.eyebrow}>一步一步，学会桥牌</span><h1 tabIndex={-1} ref={heading}>桥牌教程</h1><p>20课标准SAYC叫牌 · 20课打牌</p></div>{progress.lessonId&&lessonById(progress.lessonId)&&<button className={styles.primary} onClick={()=>openLesson(progress.lessonId!)}>继续学习 →</button>}</div>
   <div className={styles.courseTabs} role="group" aria-label="课程分类"><button aria-pressed={course==='bidding'} onClick={()=>setCourse('bidding')}>叫牌 · SAYC</button><button aria-pressed={course==='play'} onClick={()=>setCourse('play')}>打牌 · 坐庄与防守</button></div>
   <div className={styles.listHeading}><span>已学完 {completed} / 20 课</span><label><input type="checkbox" checked={wrongOnly} onChange={e=>setWrongOnly(e.target.checked)}/>只看需要回顾的课</label></div>
   <progress max={20} value={completed} aria-label="课程完成进度"/>
   <div className={styles.lessonGrid}>{list.map(l=><button key={l.id} data-testid={`lesson-${l.id}`} className={styles.lessonCard} onClick={()=>openLesson(l.id,wrongIn(l))}><span>{String(l.number).padStart(2,'0')} {progress.completed.includes(l.id)?'· 已学完':''}</span><h2>{l.title}</h2><p>{l.goal}</p><b>{wrongIn(l)?'回顾练习':'开始学习'} →</b></button>)}</div>{!list.length&&<p>这里暂时没有需要回顾的课程。</p>}
  </>:<>
   <a className={styles.back} href="#/learn">← 课程目录</a><div className={styles.title}><div><span className={styles.eyebrow}>{lesson.course==='bidding'?'标准SAYC · 叫牌':'打牌 · 坐庄与防守'} / 第{lesson.number}课</span><h1 tabIndex={-1} ref={heading}>{lesson.title}</h1><p>{lesson.goal}</p></div></div>
   <div className={styles.steps} aria-label="本课进度">{stages.map((stage,i)=><span key={stage} aria-current={step===i?'step':undefined}>{i+1}<small>{stage}</small></span>)}</div>
   <article className={styles.lessonBody}>
    {step===0&&lesson.reading.map(section=><section key={section.heading}><h2>{section.heading}</h2>{section.text.map((text,i)=><p key={i}>{text}</p>)}</section>)}
    {step===1&&<Question key={lesson.example.id} question={lesson.example} progress={progress} update={update} worked/>}
    {step===2&&currentExercise&&<><p className={styles.exerciseCount}>练习 {progress.exercise+1} / {lesson.exercises.length}</p><Question key={currentExercise.id} question={currentExercise} progress={progress} update={update}/><div className={styles.exerciseNavigation}><button disabled={progress.exercise===0} onClick={()=>update(p=>({...p,exercise:p.exercise-1}))}>上一题</button><button disabled={progress.exercise>=3||!progress.answers[currentExercise.id]?.correct} onClick={()=>update(p=>({...p,exercise:p.exercise+1}))}>下一题</button></div></>}
    {step===3&&<Practice key={lesson.id} lesson={lesson} progress={progress} update={update} onCollected={setPracticeCollected}/>}
    {step===4&&<><h2>记住这几件事</h2><ul>{lesson.summary.map((text,i)=><li key={i}>{text}</li>)}</ul><p>专项练习首次独立答对 {lesson.exercises.filter(q=>progress.answers[q.id]?.firstCorrect).length} / {lesson.exercises.length} 题。</p><button className={styles.primary} disabled={!lesson.exercises.every(q=>progress.answers[q.id]?.correct)||!practiceDone} onClick={()=>update(p=>({...p,completed:[...new Set([...p.completed,lesson.id])]}))}>{progress.completed.includes(lesson.id)?'本课已学完':'完成本课'}</button>{progress.completed.includes(lesson.id)&&<a className={styles.nextLesson} href={`#/learn/${lessonById(`${lesson.course==='bidding'?'b':'p'}${String(lesson.number+1).padStart(2,'0')}`)?.id??''}`}>{lesson.number<20?'下一课 →':'回到课程目录 →'}</a>}</>}
   </article>
   <div className={styles.stageNavigation}><button disabled={step===0} onClick={()=>update(p=>({...p,step:Math.max(0,p.step-1)}))}>← 上一步</button><span>{step+1} / 5</span><button disabled={step===4||!ready} onClick={()=>update(p=>({...p,step:Math.min(4,p.step+1)}))}>{step===3?'本课回顾':'继续'} →</button></div>
  </>}
 </section>;
}
