import { afterEach, expect, it, vi } from 'vitest';
import { appendAIChoice, queueAISession, readAISession, restoreAIChoices, undoAIChoices, type AIBoardJournal } from '../src/persistence/ai-session';
import type { CloudSeatHistory } from '../src/ai/cloud-full-strategy';
import type { Seat } from '../src/core/types';

const assistant = (content: string) => ({ role: 'assistant' as const, content });
const user = (content: string) => ({ role: 'user' as const, content });
const history = (controller: Seat, messages: CloudSeatHistory['messages']): CloudSeatHistory => ({
  controller, messages, phase: 'play', auctionLength: 5, playPly: 44, completeTricks: 11,
  dummyRevealed: true, promiseSnapshots: { N: undefined, E: undefined, S: undefined, W: undefined },
});

afterEach(() => vi.unstubAllGlobals());

it('preserves exact long replies, checkpoints and separate seat histories across a save and an undo', async () => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { setItem: (key: string, value: string) => values.set(key, value), getItem: (key: string) => values.get(key) ?? null });
  const journal: AIBoardJournal = { id: 'board-instance', head: null, turns: [] };
  const opening = history('N', [user('完整公开牌局'), assistant('保留进手。\n'.repeat(50_000))]);
  const first = { seat: 'N' as const, history: opening, plan: { line: '保留明手进手', ply: 0 } };
  appendAIChoice(journal, 1, first);
  appendAIChoice(journal, 2, { seat: 'E', history: history('E', [user('东家信息'), assistant('东家计划')]) });
  const following = history('N', [...opening.messages, user('墩进展'), assistant('追加后的计划')]);
  appendAIChoice(journal, 3, { seat: 'N', history: following }, first);
  expect(journal.turns[2].append).toEqual(following.messages.slice(2));
  await queueAISession({ version: 1, session: '完整牌局', journal });
  const saved = await readAISession();
  expect(saved?.session).toBe('完整牌局');
  expect(restoreAIChoices(saved!.journal).get('N')).toEqual({ seat: 'N', history: following, plan: first.plan });
  expect(restoreAIChoices(saved!.journal).get('E')?.history.messages).toHaveLength(2);
  undoAIChoices(saved!.journal, 1);
  expect(restoreAIChoices(saved!.journal).get('N')).toEqual(first);
  expect(restoreAIChoices(saved!.journal).get('E')).toBeUndefined();
  appendAIChoice(saved!.journal, 2, { seat: 'N', history: history('N', [...opening.messages, user('撤销后重新打'), assistant('改线')]) }, first);
  expect(saved!.journal.turns).toHaveLength(4);
  expect(restoreAIChoices(saved!.journal).get('N')?.history.messages.at(-1)).toEqual(assistant('改线'));
});
