import type { TutorialQuestion } from './types';
/** Stable across refresh, so authored answer order cannot become a guessing shortcut. */
export function orderedOptions(question:TutorialQuestion) {
 const options=[...question.options];let seed=2166136261;
 for(const c of question.id)seed=Math.imul(seed^c.charCodeAt(0),16777619)>>>0;
 for(let i=options.length-1;i>0;i--){seed=(Math.imul(seed,1664525)+1013904223)>>>0;const j=seed%(i+1);[options[i],options[j]]=[options[j],options[i]];}
 return options;
}
