import { createRoot } from 'react-dom/client';
import { Component, type ReactNode } from 'react';
import './ui/global.css';

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <main className="fatal"><h1>BridgeLab 暂时无法显示牌桌</h1><p>已保存的牌局仍保留在本机。刷新页面会尝试恢复。</p><button onClick={() => location.reload()}>刷新并恢复</button></main>;
    return this.props.children;
  }
}
const root = createRoot(document.getElementById('root')!);
root.render(<main className="fatal" role="status">正在打开牌例库…</main>);
async function start() {
  try {
    let recoveryPending = false;
    try { recoveryPending = localStorage.getItem('bridgelab.personal-library.v3.7.restore-journal') !== null; } catch { /* IndexedDB-only use remains available. */ }
    const { ensureRecovery } = await import('./library/backup');
    await ensureRecovery();
    // Imported legacy validators initialize cached preferences. Reload once after a
    // recovered journal so every unchanged engine reads the restored preferences.
    if (recoveryPending) { location.reload(); return; }
    const { ensureMigration } = await import('./library/repository');
    await ensureMigration();
    const { default: App } = await import('./ui/App');
    root.render(<ErrorBoundary><App /></ErrorBoundary>);
  } catch {
    root.render(<main className="fatal"><h1>暂时无法打开本地资料</h1><p>原有牌局和牌例仍保留。请检查可用存储空间后重试。</p><button onClick={() => location.reload()}>重新打开</button></main>);
  }
}
void start();
