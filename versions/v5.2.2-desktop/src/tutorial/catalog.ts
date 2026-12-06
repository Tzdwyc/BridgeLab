import { SAYC_LESSONS } from './content/sayc';
import { PLAY_LESSONS } from './content/play';
export const LESSONS = [...SAYC_LESSONS,...PLAY_LESSONS];
export const lessonById = (id: string) => LESSONS.find(lesson=>lesson.id===id);
export const PILOT_IDS = ['b03','b10','b12','p01','p06','p18'];
