import { useEffect, useRef, type PointerEvent } from 'react';

interface Props {
  className: string;
  disabled: boolean;
  busy: boolean;
  cloud: boolean;
  canSwitch: boolean;
  onHint: () => void;
  onSwitch: () => void;
}

export function CloudHintButton({ className, disabled, busy, cloud, canSwitch, onHint, onSwitch }: Props) {
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const held = useRef(false);
  const switchMode = useRef(onSwitch);
  switchMode.current = onSwitch;

  function release() {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  }

  useEffect(() => release, []);
  useEffect(() => { if (disabled || !canSwitch) release(); }, [disabled, canSwitch]);

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (!canSwitch || event.button !== 0 || !event.isPrimary) return;
    release();
    held.current = false;
    const { clientX: x, clientY: y } = event;
    press.current = { x, y, timer: setTimeout(() => {
      held.current = true;
      release();
      switchMode.current();
    }, 500) };
  }

  return <button type="button" className={className} data-testid="table-hint" disabled={disabled}
    aria-label={cloud ? 'AI 提示' : '提示'} aria-busy={busy}
    title={canSwitch ? '长按或按 Shift+Enter 切换提示模式' : undefined}
    onPointerDown={start} onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
    onPointerMove={event => {
      const point = press.current;
      if (point && Math.hypot(event.clientX - point.x, event.clientY - point.y) > 10) release();
    }} onContextMenu={event => { if (canSwitch) event.preventDefault(); }}
    onKeyDown={event => {
      if (canSwitch && event.key === 'Enter' && event.shiftKey && !event.repeat) {
        event.preventDefault(); onSwitch();
      }
    }} onClick={event => {
      if (held.current && event.detail > 0) { held.current = false; return; }
      if (!busy) onHint();
    }}>{busy ? '提示中…' : cloud ? '◇ AI 提示' : '◇ 提示'}</button>;
}
