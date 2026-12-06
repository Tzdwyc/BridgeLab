const contextCodes = new Set([
  'context_length_exceeded', 'context_window_exceeded', 'max_context_length_exceeded', '1261',
]);
const unavailableCodes = new Set([
  'model_not_found', 'modelnotfound', 'invalid_model', 'model_not_available', 'model_access_denied', '1211',
]);
const tokenLimits = [
  /\[\s*\d+\s*,\s*(\d[\d,]*)\s*\]/,
  /\bbetween\s+\d[\d,]*\s+and\s+(\d[\d,]*)/i,
  /\b(?:less than or equal to|no (?:greater|more) than|(?:must|should|can) not exceed|cannot exceed|at most|(?:upper bound|maximum)(?:\s+(?:is|of))?)\s*[:=]?\s*(\d[\d,]*)/i,
  /<=\s*(\d[\d,]*)/,
];

export function chatError({ status, body }, decision) {
  if (![400, 403, 404, 413, 422].includes(status)) return {};
  let error;
  try { ({ error } = JSON.parse(body)); } catch { return {}; }
  if (!error || typeof error !== 'object') return {};
  const codes = [error.code, error.type].map(value => String(value ?? '').toLowerCase());
  const message = typeof error.message === 'string' ? error.message : '';
  if (codes.some(code => contextCodes.has(code))) {
    return { code: decision ? 'context_length_exceeded' : 'model_parameter' };
  }
  if (codes.some(code => unavailableCodes.has(code))) return { code: 'model_unavailable' };
  if (status !== 400 && status !== 422) return {};
  if (/\b(?:stream['"]?\s*[:=]\s*true|set\s+['"]?stream['"]?\s+to\s+true)\b/i.test(message)
      || /\b(?:only (?:support(?:s|ed)?|available in|allowed in)|requires?)\s+(?:incremental|stream(?:ing)?)\b/i.test(message)
      || /\bnon[- ]?stream(?:ing)?\b.{0,64}\b(?:unsupported|not supported|not allowed)\b/i.test(message)
      || /\bstream(?:ing)?(?:\s+(?:mode|output))?\s+(?:is\s+)?(?:required|mandatory)\b/i.test(message)) {
    return { code: 'model_stream_required', stream: true };
  }
  if (/\bmax_(?:completion_)?tokens\b/i.test(message) || ['max_tokens', 'max_completion_tokens'].includes(error.param)) {
    if (/\bmax_completion_tokens\b/i.test(message) && /\b(?:instead|use|replace)\b/i.test(message)) {
      return { code: 'model_output_limit', tokenField: 'max_completion_tokens' };
    }
    for (const pattern of tokenLimits) {
      const match = message.match(pattern);
      const limit = match && Number(match[1].replaceAll(',', ''));
      if (Number.isSafeInteger(limit) && limit > 0) return { code: 'model_output_limit', limit };
    }
    return { code: 'model_output_limit', tokenField: null };
  }
  return { code: 'model_parameter' };
}

export function chatStreamJSON(body) {
  let content = '';
  let completed = false;
  let finishReason;
  let usage;
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n').trim();
    if (!data) continue;
    if (data === '[DONE]') {
      completed = true;
      break;
    }
    const chunk = JSON.parse(data);
    if (chunk?.error) throw new Error('Chat completion stream failed');
    if (chunk?.usage) usage = chunk.usage;
    const choice = chunk?.choices?.find(item => item?.index === 0 || item?.index === undefined);
    if (choice?.finish_reason) {
      completed = true;
      finishReason = choice.finish_reason;
    }
    if (typeof choice?.delta?.content === 'string') content += choice.delta.content;
  }
  if (!completed) throw new Error('Incomplete chat completion stream');
  return { choices: [{ message: { content }, finish_reason: finishReason }], usage };
}
