import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { cloudStatus, saveCloudConfig, clearCloudConfig, testCloudConnection, listCloudModels, getCloudConfig, subscribeCloudConfig, getCloudUsage, subscribeCloudUsage, DEFAULT_CLOUD_REASONING, type CloudConfig, type CloudReasoningEffort } from '../ai/cloud-client';
import styles from './App.module.css';

const connectionMessage = (error: unknown) => {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
  switch (code) {
    case 'auth': return '认证失败，请检查 API Key。';
    case 'quota': return '服务暂时限流或额度不足。';
    case 'timeout': return '连接超时，请稍后重试。';
    case 'dns': return '无法解析模型服务域名。请检查接口地址和网络。';
    case 'address_blocked': return '模型域名解析到了受限地址。请检查代理的 DNS 设置。';
    case 'proxy': return '系统代理无法连接模型服务。';
    case 'tls': return '无法建立 HTTPS 安全连接。请检查服务地址和证书。';
    case 'network': return '无法连接到模型服务。';
    case 'config': return '请检查 HTTPS 地址、模型名和密钥。';
    case 'model_output_limit': return '模型拒绝了本次请求的输出额度。请切换模型再试。';
    case 'model_stream_required': return '模型要求流式响应，当前连接无法使用流式响应。请切换模型再试。';
    case 'model_unavailable': return '当前账号或接口无法使用所选模型。请检查模型名称和服务商授权。';
    case 'model_parameter': return '模型拒绝了请求参数。请检查接口地址和模型的 Chat Completions 兼容性。';
    case 'tested_model_required': return '所选模型尚未在当前接口和密钥下通过连接测试。请保存设置后测试该模型。';
    case 'context_length_exceeded': return '本次请求超出了模型可用的上下文长度。';
    case 'invalid':
    case 'invalid_response': return '返回格式不兼容，请核对服务地址和模型。';
    default: return '模型连接暂不可用。';
  }
};

function modelEndpoint(value: string): string {
  try {
    const url = new URL(value.trim());
    url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
    return url.href;
  } catch { return value.trim(); }
}

export function CloudModelSettings({ onChanged }: { onChanged: () => void }) {
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [hasDraftKey, setHasDraftKey] = useState(false);
  const [savedEndpoint, setSavedEndpoint] = useState('');
  const [savedModel, setSavedModel] = useState('');
  const [reasoningApplies, setReasoningApplies] = useState(false);
  const [remember, setRemember] = useState(false);
  const [reasoningEffort, setReasoningEffort] = useState<CloudReasoningEffort>(DEFAULT_CLOUD_REASONING);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const config = useSyncExternalStore(subscribeCloudConfig, getCloudConfig);
  const usage = useSyncExternalStore(subscribeCloudUsage, getCloudUsage);
  const keyInput = useRef<HTMLInputElement>(null);
  const discovery = useRef<AbortController | null>(null);
  const populate = (config: CloudConfig) => {
    setBaseUrl(config.baseUrl);
    setSavedEndpoint(modelEndpoint(config.baseUrl));
    setModel(config.model);
    setSavedModel(config.model);
    setHasKey(config.hasKey);
    setHasDraftKey(false);
    setRemember(config.remember);
    setReasoningEffort(config.reasoningEffort);
    setReasoningApplies(config.reasoningApplies);
    setDirty(false);
  };
  useEffect(() => {
    let active = true;
    void cloudStatus().then(config => {
      if (active) populate(config.config);
    }).catch(error => {
      if (active) setMessage(connectionMessage(error));
    }).finally(() => { if (active) setBusy(false); });
    return () => { active = false; discovery.current?.abort(); };
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!keyInput.current || busy) return;
    const key = keyInput.current.value.trim();
    keyInput.current.value = '';
    setHasDraftKey(false);
    setBusy(true);
    setMessage('');
    try {
      populate((await saveCloudConfig({ baseUrl, model, remember, reasoningEffort, ...(key ? { key } : {}) })).config);
      onChanged();
      setMessage('模型设置已保存。');
    } catch (error) {
      setMessage(connectionMessage(error));
    } finally { setBusy(false); }
  };
  const endpoint = baseUrl.trim().replace(/\/+$/, '');
  const matchesSavedEndpoint = modelEndpoint(endpoint) === savedEndpoint;
  const canList = Boolean(endpoint && (hasDraftKey || hasKey && matchesSavedEndpoint));
  const fetchModels = async () => {
    if (busy || !canList) return;
    const control = new AbortController();
    discovery.current = control;
    const key = keyInput.current?.value.trim();
    setBusy(true);
    setMessage('');
    try {
      const models = await listCloudModels(key ? { baseUrl: endpoint, key } : {}, control.signal);
      if (control.signal.aborted) return;
      setAvailableModels(models);
      if (models.length === 0) setMessage('服务未返回可用模型，可以手填模型名称。');
    } catch (error) {
      if (control.signal.aborted) return;
      setAvailableModels([]);
      setMessage('获取模型列表失败，可以手填模型名称。' + connectionMessage(error));
    } finally {
      if (discovery.current === control) discovery.current = null;
      if (!control.signal.aborted) setBusy(false);
    }
  };
  const test = async () => {
    setBusy(true);
    setMessage('');
    try {
      const { usage } = await testCloudConnection();
      const tokens = usage?.cachedTokens;
      setMessage(tokens === undefined ? '连接成功。服务未报告缓存用量。' : `连接成功。缓存命中 ${tokens} 个 token。`);
    } catch (error) {
      setMessage(connectionMessage(error));
    } finally { setBusy(false); }
  };
  const clear = async () => {
    setBusy(true);
    setMessage('');
    if (keyInput.current) keyInput.current.value = '';
    setHasDraftKey(false);
    setAvailableModels([]);
    try {
      await clearCloudConfig();
      populate((await cloudStatus()).config);
      onChanged();
      setMessage('密钥已清除。');
    } catch (error) {
      setMessage(connectionMessage(error));
    } finally { setBusy(false); }
  };

  return <form autoComplete="off" onSubmit={submit}>
    <p>可连接支持 OpenAI Chat Completions 的 HTTPS 服务。测试和使用 AI 可能产生费用。</p>
    <label className={styles.fieldLabel}>接口地址<input required type="url" placeholder="https://api.example.com/v1" value={baseUrl} maxLength={512} onChange={event => { setBaseUrl(event.target.value); setAvailableModels([]); setDirty(true); }} disabled={busy} /></label>
    <label className={styles.fieldLabel}>模型名称<input required value={model} maxLength={256} onChange={event => { setModel(event.target.value); setDirty(true); }} disabled={busy} />
      {!hasDraftKey && matchesSavedEndpoint && config?.testedModels?.includes(model.trim()) && <small>已通过连接测试</small>}
    </label>
    <label className={styles.fieldLabel}>API Key<input type="password" ref={keyInput} placeholder={hasKey && matchesSavedEndpoint ? '已配置，留空沿用' : '输入 API Key'} autoComplete="new-password" maxLength={4096} onChange={event => {
      setHasDraftKey(Boolean(event.target.value.trim())); setAvailableModels([]); setDirty(true);
    }} disabled={busy} /></label>
    <button className={styles.secondaryButton} type="button" disabled={busy || !canList} onClick={() => void fetchModels()}>获取模型列表</button>
    {availableModels.length > 0 && <label className={styles.fieldLabel}>可用模型<select
      aria-label="可用模型" disabled={busy} value={availableModels.includes(model) ? model : ''} onChange={event => { setModel(event.target.value); setDirty(true); }}>
      <option value="" disabled>选择模型</option>
      {availableModels.map(id => <option key={id} value={id}>{id}</option>)}
    </select></label>}
    <label className={styles.fieldLabel}>推理强度<select aria-label="推理强度" value={reasoningEffort} disabled={busy}
      onChange={event => { setReasoningEffort(event.target.value as CloudReasoningEffort); setDirty(true); }}>
      <option value="low">低</option><option value="medium">中</option><option value="high">高（默认）</option>
    </select><small>{hasKey && matchesSavedEndpoint && model.trim() === savedModel && !reasoningApplies
      ? '当前模型使用服务商默认的推理设置' : '适用于支持推理强度的模型'}</small></label>
    <label><input type="checkbox" checked={remember} onChange={event => { setRemember(event.target.checked); setDirty(true); }} disabled={busy} />在此设备上记住密钥</label>
    <div className={styles.modalActions}>
      <button className={styles.primaryButton} type="submit" disabled={busy || !dirty}>保存</button>
      <button className={styles.secondaryButton} type="button" disabled={busy || dirty || !hasKey} onClick={() => void test()}>测试连接</button>
      <button className={styles.secondaryButton} type="button" disabled={busy || !hasKey} onClick={() => void clear()}>清除密钥</button>
    </div>
    {message && <p role="status">{message}</p>}
    {usage.requests > 0 && <p data-testid="cloud-usage">
      本次打开已收到 {usage.requests} 次模型响应。
      {usage.inputTokens === undefined ? ' 服务未报告输入量。' : ` 已报告输入 ${usage.inputTokens} 个 token。`}
      {usage.cachedTokens === undefined ? ' 服务未报告缓存用量。' : ` ${usage.cacheReports} 次响应报告缓存，合计命中 ${usage.cachedTokens} 个 token。`}
    </p>}
  </form>;
}
