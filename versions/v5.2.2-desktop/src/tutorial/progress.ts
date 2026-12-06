export const TUTORIAL_STORAGE_KEY='bridgelab.tutorial.v1';
export interface AnswerProgress { selected: string; attempts: number; correct: boolean; firstCorrect: boolean; hintsUsed: number }
export interface TutorialProgress {
 version: 1; lessonId: string | null; step: number; exercise: number;
 answers: Record<string,AnswerProgress>; completed: string[]; playActions: Record<string,string[]>;
}
export const emptyProgress = ():TutorialProgress=>({version:1,lessonId:null,step:0,exercise:0,answers:{},completed:[],playActions:{}});
export function decodeProgress(raw: string | null):TutorialProgress {
 const blank=emptyProgress();if(!raw)return blank;
 try {
  const d=JSON.parse(raw);if(!d||d.version!==1)return blank;
  if(typeof d.lessonId==='string'&&/^[bp]\d{2}$/.test(d.lessonId))blank.lessonId=d.lessonId;
  if(Number.isInteger(d.step)&&d.step>=0&&d.step<=4)blank.step=d.step;
  if(Number.isInteger(d.exercise)&&d.exercise>=0&&d.exercise<4)blank.exercise=d.exercise;
  if(Array.isArray(d.completed))blank.completed=[...new Set<string>(d.completed.filter((v:unknown)=>typeof v==='string'&&/^[bp]\d{2}$/.test(v)))].slice(0,40);
  if(d.answers&&typeof d.answers==='object')for(const [id,value] of Object.entries(d.answers).slice(0,500)){
   const a=value as Partial<AnswerProgress>;
   if(/^[bp]\d{2}-[a-zA-Z0-9_-]{1,70}$/.test(id)&&a&&typeof a.selected==='string'&&a.selected.length<=60&&Number.isInteger(a.attempts)&&Number(a.attempts)>=0&&Number(a.attempts)<=10000&&typeof a.correct==='boolean'&&typeof a.firstCorrect==='boolean'&&Number.isInteger(a.hintsUsed)&&Number(a.hintsUsed)>=0&&Number(a.hintsUsed)<=20)blank.answers[id]=a as AnswerProgress;
  }
  if(d.playActions&&typeof d.playActions==='object')for(const [id,value]of Object.entries(d.playActions).slice(0,40))
   if(/^[bp]\d{2}$/.test(id)&&Array.isArray(value)&&value.length<=52&&value.every(v=>typeof v==='string'&&/^[SHDC](?:[2-9]|1[0-4])$/.test(v)))blank.playActions[id]=value;
  return blank;
 }catch{return blank;}
}
export function answerQuestion(progress:TutorialProgress,id:string,selected:string,correct:boolean,hintsUsed:number):TutorialProgress {
 const old=progress.answers[id];
 return {...progress,answers:{...progress.answers,[id]:{selected,correct,attempts:(old?.attempts??0)+1,firstCorrect:old&&old.attempts>0?old.firstCorrect:(correct&&Math.max(old?.hintsUsed??0,hintsUsed)===0),hintsUsed:Math.max(old?.hintsUsed??0,hintsUsed)}}};
}
export function useQuestionHint(progress:TutorialProgress,id:string,count:number):TutorialProgress {
 const old=progress.answers[id]??{selected:'',attempts:0,correct:false,firstCorrect:false,hintsUsed:0};
 return {...progress,answers:{...progress.answers,[id]:{...old,hintsUsed:Math.max(old.hintsUsed,count)}}};
}
export function loadProgress():TutorialProgress {try{return decodeProgress(localStorage.getItem(TUTORIAL_STORAGE_KEY));}catch{return emptyProgress();}}
export function saveProgress(progress:TutorialProgress):void {try{localStorage.setItem(TUTORIAL_STORAGE_KEY,JSON.stringify(progress));}catch{/* Learning stays usable if persistence is unavailable. */}}
