import type { Match, MatchMode, MatchSummary } from '../match/engine';
import { matchSummary, validateMatch } from '../match/engine';
import type { Session } from './session';
import { isFinished, toRecord } from '../core/game';
import { ensureMigration, readLibrary, updateLibrary } from '../library/repository';
import { canonical, fingerprint } from '../library/validation';

export async function putMatch(match: Match): Promise<void> {
  const clean = validateMatch(match); await ensureMigration();
  await updateLibrary(state => {
    const old = state.matches.find(m => m.id === clean.id);
    if (old && canonical(old) !== canonical(clean)) {
      if (old.status !== 'active') throw new Error('已归档比赛不能覆盖，请使用新的比赛标识');
      state.matches[state.matches.indexOf(old)] = clean;
    } else if (!old) state.matches.push(clean);
  });
}
export async function getMatch(id: string): Promise<Match | null> { await ensureMigration(); return (await readLibrary()).matches.find(m => m.id === id) ?? null; }
export async function allMatches(): Promise<Match[]> { await ensureMigration(); return (await readLibrary()).matches.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
export async function listMatches(mode?: MatchMode): Promise<MatchSummary[]> { return (await allMatches()).filter(m => !mode || m.mode === mode).map(matchSummary); }
export async function exportMatches(): Promise<string> { return JSON.stringify({ format: 'bridgelab.matches', version: 1, matches: await allMatches() }, null, 2); }
export async function importMatches(raw: string): Promise<number> {
  const file = JSON.parse(raw); if (file?.format !== 'bridgelab.matches' || file.version !== 1 || !Array.isArray(file.matches)) throw new Error('比赛档案格式不支持');
  const matches = file.matches.map(validateMatch) as Match[]; if (new Set(matches.map(m => m.id)).size !== matches.length) throw new Error('文件包含重复比赛标识');
  await ensureMigration(); let added = 0;
  await updateLibrary(state => { for (const match of matches) {
    const old = state.matches.find(m => m.id === match.id);
    if (old && canonical(old) === canonical(match)) continue;
    const clean = old ? { ...match, id: match.id.slice(0, 60) + '-import-' + fingerprint(match) } : match;
    if (!state.matches.some(m => m.id === clean.id && canonical(m) === canonical(clean))) { if (state.matches.some(m => m.id === clean.id)) throw new Error('导入标识冲突，请重新导出完整备份'); state.matches.push(clean); added++; }
  } }); return added;
}
export async function archiveLegacySession(session: Session): Promise<void> {
  const games = [...session.history, ...(session.game ? [session.game] : [])]; if (!games.length) return;
  const records = games.map(toRecord), id = 'legacy-v035-' + fingerprint(records); if (await getMatch(id)) return;
  const now = new Date().toISOString();
  await putMatch({ version: 1, id, legacy: true, softwareVersion: games.every(g => g.biddingSystem && g.agreementVersion) ? '3.0.0' : '0.3.5', mode: 'total', boardCount: games.length, assisted: true, status: games.every(isFinished) ? 'completed' : 'unfinished', createdAt: now, updatedAt: now, seed: games[0].seed, currentBoard: games.length, config: { biddingSystem: session.gameSystem, playStrength: session.playStrength }, boards: games.map(g => ({ number: g.board, main: toRecord(g), reference: null, scoreNS: null, referenceScoreNS: null, difference: null, imps: null })), totalScore: 0, totalImps: 0, completedBoards: 0 });
}

