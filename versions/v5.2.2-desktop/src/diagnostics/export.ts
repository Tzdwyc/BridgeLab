import { nativeFiles } from '../platform/files';
import { decodeFeedback, type FeedbackBundle } from './feedback';

/** Existing local file bridge also handles Android's document picker. */
export async function saveFeedback(bundle: FeedbackBundle): Promise<boolean> {
  const raw = JSON.stringify(bundle);
  decodeFeedback(raw);
  const board = bundle.record?.board ?? bundle.publicSnapshot?.board ?? 1;
  const filename = `BridgeLab-feedback-board-${board}.json`;
  const native = nativeFiles();
  if (native) return native.saveFile(filename, raw);
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
  try { const link = document.createElement('a'); link.href = url; link.download = filename; link.click(); }
  finally { URL.revokeObjectURL(url); }
  return true;
}
