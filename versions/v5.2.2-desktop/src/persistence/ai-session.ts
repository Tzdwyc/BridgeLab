import type { CloudSeatHistory } from '../ai/cloud-full-strategy';
import type { GameAction, Seat } from '../core/types';

export interface SavedPlayPlan { line: string; ply: number; keep?: readonly string[] }
export interface SavedAIChoice { seat: Seat; history: CloudSeatHistory; plan?: SavedPlayPlan }
export interface SavedClaim {
  seat: Seat;
  tricks: number;
  remainingTricks: number;
  publicKey: string;
  sourceSeed: string;
  sourceActions: number;
  action: GameAction;
  source?: 'local' | 'cloud';
  line?: string;
  needsPartnerConsent?: boolean;
  choice?: SavedAIChoice;
}

type Turn = Omit<SavedAIChoice, 'history'> & {
  parent: number | null;
  actionCount: number;
  prefix: number;
  history: Omit<CloudSeatHistory, 'messages'>;
  append: CloudSeatHistory['messages'];
};
export interface AIBoardJournal {
  id: string;
  head: number | null;
  turns: Turn[];
  declined?: { side: 'NS' | 'EW'; actionCount: number }[];
}
export interface SavedAISession {
  version: 1;
  revision?: string;
  session: string;
  journal: AIBoardJournal;
  referenceJournal?: AIBoardJournal;
  claim?: SavedClaim;
}

export function restoreAIChoices(journal: AIBoardJournal) {
  const path: Turn[] = [];
  for (let index = journal.head; index !== null;) {
    const turn = journal.turns[index];
    if (!turn || (turn.parent !== null && (turn.parent < 0 || turn.parent >= index))) throw new Error('AI 历史分支损坏');
    path.push(turn);
    index = turn.parent;
  }
  const choices = new Map<Seat, SavedAIChoice>();
  for (const turn of path.reverse()) {
    const prior = choices.get(turn.seat);
    const messages = prior?.history.messages ?? [];
    if (turn.prefix < 0 || turn.prefix > messages.length) throw new Error('AI 历史位置损坏');
    const { seat, plan, history } = turn;
    if (history.controller !== seat) throw new Error('AI 历史座位不符');
    choices.set(seat, { seat, history: { ...history, messages: [...messages.slice(0, turn.prefix), ...turn.append] },
      plan: plan ?? prior?.plan });
  }
  return choices;
}

export function appendAIChoice(journal: AIBoardJournal, actionCount: number, choice: SavedAIChoice, prior?: SavedAIChoice) {
  const previous = prior?.history.messages ?? [];
  const { messages, ...history } = choice.history;
  let prefix = 0;
  while (prefix < previous.length && prefix < messages.length
    && previous[prefix].role === messages[prefix].role && previous[prefix].content === messages[prefix].content) prefix++;
  journal.turns.push({ seat: choice.seat, plan: choice.plan, parent: journal.head, actionCount, prefix, history,
    append: messages.slice(prefix) });
  journal.head = journal.turns.length - 1;
}

export function undoAIChoices(journal: AIBoardJournal, actionCount: number): void {
  while (journal.head !== null && journal.turns[journal.head].actionCount > actionCount) {
    journal.head = journal.turns[journal.head].parent;
  }
  if (journal.declined) journal.declined = journal.declined.filter(entry => entry.actionCount < actionCount);
}

const databaseName = 'bridgelab.ai-game-sessions.v1';
const fallbackKey = 'bridgelab.ai-game-session.v1';
export const RESTORED_BOARD_KEY = 'bridgelab.ai-restored-board.v1';
let database: Promise<IDBDatabase> | undefined;
let activeRevision: string | undefined;
function openDatabase(): Promise<IDBDatabase> {
  return database ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sessions');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('AI 牌局存档暂不可用'));
  });
}

export async function readAISession(): Promise<SavedAISession | null> {
  if (typeof indexedDB === 'undefined') {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(fallbackKey);
    const value = raw ? JSON.parse(raw) as SavedAISession : null;
    activeRevision = value?.revision;
    return value;
  }
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('sessions');
    const store = tx.objectStore('sessions');
    const active = store.get('active');
    let value: SavedAISession | null = null;
    active.onsuccess = () => {
      if (typeof active.result !== 'string') return;
      const game = store.get(active.result);
      game.onsuccess = () => { value = game.result ?? null; };
    };
    tx.oncomplete = () => { activeRevision = value?.revision; resolve(value); };
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

let writeQueue = Promise.resolve();
export function queueAISession(value: SavedAISession): Promise<void> {
  const snapshot = structuredClone(value);
  const save = async () => {
    snapshot.revision = Array.from(crypto.getRandomValues(new Uint32Array(4)), item => item.toString(16)).join('-');
    if (typeof indexedDB === 'undefined') {
      if (typeof localStorage !== 'undefined') localStorage.setItem(fallbackKey, JSON.stringify(snapshot));
      activeRevision = snapshot.revision;
      return;
    }
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite');
      const store = tx.objectStore('sessions');
      const revision = store.get('active-revision');
      revision.onsuccess = () => {
        if (revision.result !== activeRevision) {
          tx.abort();
          reject(new Error('牌局已在其他窗口更新'));
          return;
        }
        store.put(snapshot, snapshot.journal.id);
        store.put(snapshot.journal.id, 'active');
        store.put(snapshot.revision, 'active-revision');
      };
      tx.oncomplete = () => { activeRevision = snapshot.revision; resolve(); };
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  };
  const write = writeQueue.then(save);
  writeQueue = write.catch(() => {});
  return write;
}
