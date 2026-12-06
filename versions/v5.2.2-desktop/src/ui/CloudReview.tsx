import { useEffect, useRef, useState } from 'react';
import { observe } from '../ai/observation';
import { cloudDecide, getCloudDecisionWaitMs } from '../ai/cloud-client';
import { type GameState } from '../core/types';
import { type PositionResult } from '../analysis/types';
import styles from './AnalysisPage.module.css';

const reviewPrefix = 'BridgeLab 单步复盘 v1。用简洁中文说明当前叫牌或出牌的取舍。以行动者当时可见的信息为依据，最多说明一个替代选择和主要风险。若有双明手事后统计，单独标成事后参考，不能拿它当作当时已知的信息。不要编造未知手牌、约定或结果。';

export function CloudReview({ game, originalAction, dds }: { game: GameState; originalAction: string; dds?: PositionResult }) {
  const pending = useRef<AbortController | null>(null);
  const [reply, setReply] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);

  async function review() {
    const control = new AbortController();
    pending.current = control;
    setBusy(true);
    setReply('');
    const deadline = setTimeout(() => control.abort(), getCloudDecisionWaitMs());
    try {
      const obs = observe(game);
      const played = obs.phase === 'play' ? dds?.candidates.find(card => card.cardId === originalAction) : undefined;
      const payload = {
        system: game.biddingSystem ?? 'unknown',
        seat: obs.seat, actingSeat: obs.actingSeat, vulnerability: obs.vulnerability,
        hand: obs.hand.map(card => card.id), auction: obs.auction, originalAction,
        ...(obs.phase === 'play' ? {
          contract: obs.contract, visibleDummy: obs.dummy && { seat: obs.dummy.seat, cards: obs.dummy.cards.map(card => card.id) },
          completedTricks: obs.completedTricks.map(trick => trick.plays.map(play => [play.seat, play.card.id])),
          currentTrick: obs.currentTrick.map(play => [play.seat, play.card.id]), tricksWon: obs.tricksWon,
          ...(dds && played ? { doubleDummyAfterward: { bestDeclarerTricks: dds.declarerTricks, actualDeclarerTricks: played.declarerTricks } } : {}),
        } : {}),
      };
      const answer = await cloudDecide([{ role: 'system', content: reviewPrefix }, { role: 'user', content: JSON.stringify(payload) }], control.signal);
      if (!control.signal.aborted) setReply(answer.content.trim().slice(0, 650));
    } catch {
      if (pending.current === control) setReply('AI 复盘暂不可用。');
    } finally {
      clearTimeout(deadline);
      if (pending.current === control) { pending.current = null; setBusy(false); }
    }
  }

  return <div className={styles.fileActions}>
    <button type="button" onClick={() => void review()} disabled={busy} data-testid="cloud-review" title="发送当前行动者可见的牌情">{busy ? 'AI 复盘中…' : 'AI 复盘本步'}</button>
    {reply && <p role="status">{reply}</p>}
  </div>;
}
