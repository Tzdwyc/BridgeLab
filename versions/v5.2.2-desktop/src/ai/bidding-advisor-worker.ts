import { chooseSystemBid, suggestSystemBid } from './bid-strategy';
import type { BiddingAdviceReply, BiddingAdviceRequest } from './bidding-advisor-client';
import { getSLModelState, setSLAssetPageUrl, setSLProfile } from './neural/browser-model';

self.onmessage = async (event: MessageEvent<BiddingAdviceRequest>) => {
  const { mode, observation, system, profileId, pageUrl } = event.data;
  let reply: BiddingAdviceReply;
  try {
    if (mode === 'rules') reply = { result: { call: chooseSystemBid(observation, system), trace: null } };
    else {
      if (system !== 'precision') {
        setSLAssetPageUrl(pageUrl);
        if (getSLModelState().profileId !== profileId) await setSLProfile(profileId);
      }
      reply = { result: await suggestSystemBid(observation, { system, allowLookahead: false }) };
    }
  } catch {
    reply = { error: '机器人叫牌未能完成' };
  }
  self.postMessage(reply);
};
