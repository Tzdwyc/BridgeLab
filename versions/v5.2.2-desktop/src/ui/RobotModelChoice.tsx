import { useEffect, useSyncExternalStore } from 'react';
import { cloudStatus, getCloudConfig, subscribeCloudConfig } from '../ai/cloud-client';
import styles from './RobotModelChoice.module.css';

const noModels: readonly string[] = [];

export function useTestedRobotModels(active = true) {
  const config = useSyncExternalStore(subscribeCloudConfig, getCloudConfig);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void cloudStatus(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [active]);
  const models = config?.hasKey ? config.testedModels ?? noModels : noModels;
  const preferred = config && models.includes(config.model) ? config.model : models[0] ?? '';
  return { models, preferred };
}

export function RobotModelChoice({ label, modelLabel, enabled, model, models, disabled = false, onToggle, onModel }: {
  label: string; modelLabel: string; enabled: boolean; model: string; models: readonly string[]; disabled?: boolean;
  onToggle: (enabled: boolean) => void; onModel: (model: string) => void;
}) {
  return <div className={styles.row}>
    <button type="button" role="switch" aria-label={label} aria-checked={enabled}
      className={styles.switch} disabled={disabled || (!enabled && !model)} onClick={() => onToggle(!enabled)}>
      <span className={styles.track} aria-hidden="true" />
      <span>{label}</span>
    </button>
    <select aria-label={modelLabel} value={models.includes(model) ? model : ''} disabled={disabled || !models.length}
      onChange={event => onModel(event.target.value)}>
      {!models.includes(model) && <option value="" disabled>{models.length ? '选择模型' : '暂无已验证模型'}</option>}
      {models.map(name => <option key={name} value={name}>{name}</option>)}
    </select>
  </div>;
}
