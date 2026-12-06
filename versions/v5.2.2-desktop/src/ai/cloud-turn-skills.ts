import { sideOf } from '../core/types';
import type { cloudBidFacts } from './cloud-bid-context';
import { CLOUD_BID_GUIDANCE } from './cloud-bid-context';
import type { BiddingObservation, PlayObservation } from './observation';
import { SYSTEMS, type BiddingSystem } from './systems';

export function cloudBiddingSkill(obs: BiddingObservation, system: BiddingSystem,
  facts: ReturnType<typeof cloudBidFacts>, requiredReplies?: readonly string[]) {
  const { summary } = SYSTEMS[system];
  if (requiredReplies) return {
    name: '约定应叫', agreement: summary, checks: [
      '从requiredReplies中选择。按callNotes核对本手满足的点力、套长或关键张数；人工叫品按约定理解。'
    ]
  };
  const opened = obs.auction.some(({ call }) => call.kind === 'bid');
  if (!opened) return {
    name: '开叫评估', agreement: summary, checks: [
      '比较自然开叫、无将、阻击和Pass。核对本手点力、均型、五张高花、套质、座次与局况。按callNotes核对合法候选的实际约定。'
    ]
  };
  const opposed = obs.auction.some(({ call, seat }) => sideOf(seat) !== sideOf(obs.seat) && call.kind !== 'pass');
  if (opposed) return {
    name: '竞争叫牌', agreement: summary, checks: [
      '比较本方打牌、对手打牌和加倍的结果。区分技术性、惩罚性和人工叫品。',
      ...(facts.passVsDoubleScore ? [CLOUD_BID_GUIDANCE[2]] : []),
      ...(facts.fitConflicts?.length || 'competingSuitScores' in facts ? [CLOUD_BID_GUIDANCE[3]] : [])
    ]
  };
  return {
    name: '建设性叫牌和定约选择', agreement: summary, checks: [
      CLOUD_BID_GUIDANCE[0], CLOUD_BID_GUIDANCE[1],
      '比较合适的部分定约、成局和满贯。进局或满贯所需点力结合配合、控制、止张和赢墩复核。'
    ]
  };
}

export function cloudPlayingSkill(obs: PlayObservation, attitudeOpportunity: boolean) {
  const facingNT = obs.contract.strain === 'NT';
  const openingLead = obs.completedTricks.length === 0 && obs.currentTrick.length === 0;
  const declaring = obs.seat === obs.contract.declarer;
  if (openingLead) return {
    name: '防守首攻', checks: [
      '从叫牌、局况和本手找击宕来源，比较主动进攻与安全首攻。',
      facingNT ? '核对长套建赢与进手，比较同伴可能持有的牌力与花色。'
        : '比较同伴叫套、连张、短套将吃和将牌首攻，避免轻易送墩。'
    ]
  };
  if (declaring) return {
    name: facingNT ? '无将庄家' : '有将庄家',
    checks: facingNT ? [
      '数可兑现赢墩、缺墩和失手预算。对比建套、飞牌与忍让；估计哪家取得进手后能兑现长套或回攻。',
      '检查进手、阻塞和兑现顺序。按计分方式权衡成约概率与超墩。'
    ] : [
      '数赢墩、输张和剩余将牌。对比立即调将、保留将吃、建立副套与安全打法。',
      '检查进手、失手对象和兑现顺序。按计分方式权衡成约概率与超墩。'
    ]
  };
  return {
    name: facingNT ? '无将防守' : '有将防守', checks: [
      '按击宕所需墩数比较立即兑现、回攻同伴花色和转攻，核对明手进手、庄家垫牌和搭档可能的进手。',
      facingNT ? '留意通道、长套和解封。' : '留意将吃、超将、缩将和将牌控制。',
      ...(attitudeOpportunity ? ['态度信号仅用于启用协议后发送者第一次合格跟牌。同花2至9中间点数全在本手或已打出且两牌不影响赢墩或止张时，有同花A/K/Q打较高牌鼓励，否则打较低牌。被迫或无安全等效牌也消耗机会。信号只作弱证据。'] : [])
    ]
  };
}
