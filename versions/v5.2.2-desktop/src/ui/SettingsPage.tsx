import { SYSTEMS } from '../ai/systems';
import type { GameStore } from '../controller/store';
import { AppearanceSettings, type useAppearance } from './AppearanceSettings';
import SLModelPanel from './SLModelPanel';
import styles from './App.module.css';

const systems = ['sayc', 'two-over-one', 'precision'] as const;
const speeds = [[1100, '从容 · 1.1秒'], [650, '标准 · 0.65秒'], [250, '快速 · 0.25秒'], [0, '即时']] as const;

interface SettingsPageProps {
  store: GameStore;
  appearance: ReturnType<typeof useAppearance>;
  offlineReady: boolean;
  update?: () => Promise<void>;
  install?: () => Promise<void>;
  openModel: () => void;
  openRobots?: () => void;
  openSystems: () => void;
  openHelp: () => void;
}

export default function SettingsPage({
  store, appearance, offlineReady, update, install, openModel, openRobots, openSystems, openHelp,
}: SettingsPageProps) {
  const { activeMatch: match, game, gameSystem, biddingSystem } = store;
  const matchBoard = match?.boards[match.currentBoard - 1];
  const showSeed = game && (match?.mode !== 'imp' ||
    (matchBoard && matchBoard.scoreNS !== null && matchBoard.referenceScoreNS !== null));

  return <section className={styles.settingsPage} data-testid="settings-page">
    <h1>设置</h1>
    <div className={styles.settingsGrid}>
      <AppearanceSettings appearance={appearance} />
      <section aria-labelledby="game-settings-heading">
        <h2 id="game-settings-heading">牌局</h2>
        <div className={styles.fieldLabel}>叫牌体系
          <div className={styles.settingChoices} role="group" aria-label="叫牌体系">
            {systems.map(system => <button key={system} disabled={!!match} aria-pressed={biddingSystem === system} onClick={() => store.setBiddingSystem(system)}>{SYSTEMS[system].short}</button>)}
          </div>
        </div>
        <p>{match ? `本场使用${SYSTEMS[gameSystem].name}。本场体系已固定；下场可在开始页面设置。` : game ? `本副使用${SYSTEMS[gameSystem].name}。体系选择在新牌局、下一副或重打时生效。` : '新牌局使用所选体系。四位牌手使用同一套约定。'}</p>
        <button className={styles.secondaryButton} onClick={openSystems}>查看完整体系卡与支持范围</button>
        <div className={styles.fieldLabel}>机器人行动速度
          <div className={styles.settingChoices} role="group" aria-label="机器人行动速度">
            {speeds.map(([value, label]) => <button key={value} aria-pressed={store.delay === value} onClick={() => store.setDelay(value)}>{label}</button>)}
          </div>
        </div>
        <p>南家由你控制。你坐庄时也操作明手；北家坐庄时，北家机器人操作明手。</p>
        {showSeed && <div className={styles.seedInfo}><span>本副发牌编号</span><code>{game.seed}</code></div>}
      </section>
      <section aria-labelledby="ai-settings-heading">
        <h2 id="ai-settings-heading">AI</h2>
        <SLModelPanel busy={store.thinking || store.referenceThinking} system={game ? gameSystem : biddingSystem} />
        <div className={styles.settingsActions}>
          <button className={styles.secondaryButton} onClick={openModel}>AI 模型设置</button>
          {openRobots && <button className={styles.secondaryButton} onClick={openRobots}>AI 机器人设置</button>}
          <button className={styles.secondaryButton} onClick={openHelp}>查看 AI 约定与使用说明</button>
        </div>
      </section>
      <section aria-labelledby="app-settings-heading">
        <h2 id="app-settings-heading">应用</h2>
        <div className={styles.resourceStatus}>
          <span>{offlineReady ? '离线资源已就绪' : '离线资源准备中'}</span>
          {update && <button className={styles.secondaryButton} onClick={() => void update()}>更新并刷新</button>}
          {install && <button className={styles.secondaryButton} onClick={() => void install()}>安装应用</button>}
        </div>
      </section>
    </div>
  </section>;
}
