import type { Seat, Vulnerability } from '../core/types';
export type TutorialCourse = 'bidding' | 'play';
/** Holdings use S.H.D.C order, e.g. AKQ.T98.765.432; '-' means void. */
export interface TutorialView {
  seat?: Seat; hand?: string; dummy?: string; hands?: Partial<Record<Seat, string>>;
  auction?: string[]; contract?: string; played?: string[]; note?: string;
}
export interface TutorialOption { id: string; label: string; feedback: string }
export interface TutorialQuestion {
  id: string; kind: 'choice' | 'bid' | 'card'; prompt: string; view?: TutorialView;
  options: TutorialOption[]; correct: string[]; hints: string[]; explanation: string;
}
export interface TutorialPractice {
  id: string; title: string; intro: string; dealer: Seat; vulnerability: Vulnerability;
  hands: Record<Seat, string>; auction: string[]; focus: TutorialQuestion[];
  playerSide: 'NS' | 'EW'; lessonPoint: string;
}
export interface TutorialLesson {
  id: string; course: TutorialCourse; number: number; title: string; goal: string;
  reading: { heading: string; text: string[] }[];
  example: TutorialQuestion; exercises: TutorialQuestion[]; practice: TutorialPractice;
  summary: string[]; sourceIds: string[];
}
