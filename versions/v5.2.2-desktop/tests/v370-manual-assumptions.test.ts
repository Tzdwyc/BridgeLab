import { describe, expect, it } from 'vitest';
import { newGame } from '../src/core/game';
import { PASS } from '../src/core/types';
import { makeAnalysisContract, replayDocumentLine, reviewSourceGame } from '../src/analysis/model';
import { decodeDocument } from '../src/analysis/persistence';
import { inspectManual, manualToDocument } from '../src/library/manual';
import type { ManualRecord } from '../src/library/types';

function unknownSource(): ManualRecord { return { hands: structuredClone(newGame(1, 'v370-source-unknown').initialHands), dealer: null, vulnerability: null, scenarioVulnerability: 'Both', biddingSystem: null, contract: makeAnalysisContract(2, 'H', 'S'), auction: [], plays: [] }; }

describe('manual study assumptions preserve missing original metadata', () => {
  it('reviews complete hands+contract with unknown original dealer and explicitly selected trial vulnerability', () => {
    const manual = unknownSource(); const snapshot = structuredClone(manual); expect(inspectManual(manual).canReview).toBe(true);
    const document = manualToDocument(manual, 'unknown-entry', 'unknown-revision', '未知原始信息');
    expect(manual).toEqual(snapshot); expect(document.manualContext?.manual.dealer).toBeNull(); expect(document.manualContext?.manual.vulnerability).toBeNull();
    expect(document.source.customSetup).toMatchObject({ dealer: manual.contract!.declarer, vulnerability: 'Both' }); expect(document.source.actions).toEqual([]);
    expect(document.manualContext?.assumptions).toMatchObject({ dealer: 'S', vulnerability: 'Both' }); expect(document.manualContext?.assumptions?.reason).toContain('原发牌人未知'); expect(document.manualContext?.assumptions?.reason).toContain('按试打局况计分');
    expect(reviewSourceGame(document).vulnerability).toBe('Both'); expect(replayDocumentLine(document).states[0].vulnerability).toBe('Both'); expect(decodeDocument(JSON.stringify(document))).toEqual(document);
  });
  it('never enables analysis by automatically assigning non-vulnerable when both original and trial vulnerability are missing', () => {
    const manual = unknownSource(); delete manual.scenarioVulnerability;
    expect(inspectManual(manual).issues).toEqual([]); expect(inspectManual(manual).canReview).toBe(false); expect(() => manualToDocument(manual, 'entry', 'revision', '未选择局况')).toThrow('试打局况'); expect(manual.vulnerability).toBeNull();
  });
  it('still requires a recorded dealer when an actual auction prefix exists', () => {
    const manual = unknownSource(); manual.auction = [{ seat: 'N', call: PASS }];
    expect(inspectManual(manual).canReview).toBe(false); expect(inspectManual(manual).issues[0]).toMatchObject({ field: 'dealer' }); expect(() => manualToDocument(manual, 'entry', 'revision', '叫牌缺发牌人')).toThrow('发牌人'); expect(manual.dealer).toBeNull();
  });
});
