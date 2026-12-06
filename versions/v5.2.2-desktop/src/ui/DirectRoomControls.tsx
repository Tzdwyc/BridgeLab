import { useId, useRef, useState } from 'react';
import type { Seat } from '../core/types';
import type { RoomSnapshot } from '../online/protocol';
import type { useLanRoom } from '../online/useLanRoom';
import styles from './LanRoomPage.module.css';

type Room = ReturnType<typeof useLanRoom>;

function DirectCode({ value, kind }: { value: string; kind: 'invite' | 'answer' }) {
  const inputId = useId();
  const input = useRef<HTMLTextAreaElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState('');
  const label = kind === 'invite' ? '邀请' : '回执';
  async function copy() {
    const field = input.current;
    if (!field) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch { /* The native WebView may require a selection. */ }
    if (!copied) {
      field.focus();
      field.select();
      try { copied = document.execCommand('copy'); }
      catch { /* Keep the selection available for manual copying. */ }
      if (copied) copyButton.current?.focus();
    }
    setMessage(copied ? `${label}已复制` : `请长按或使用键盘快捷键复制已选中的${label}。`);
  }
  return <div className={styles.directCode}>
    <label htmlFor={inputId}>{label}文本</label>
    <textarea id={inputId} ref={input} data-testid={kind === 'invite' ? 'direct-host-invite' : 'direct-guest-answer'}
      rows={2} value={value} readOnly spellCheck={false} dir="ltr" />
    <button type="button" ref={copyButton} data-testid={`direct-copy-${kind}`} onClick={() => void copy()}>复制{label}</button>
    {message && <small className={styles.directCopyMessage} role="status">{message}</small>}
  </div>;
}

export function DirectGuestJoin({ room, seat, recovering = false }: { room: Room; seat: Seat; recovering?: boolean }) {
  const [invite, setInvite] = useState('');
  const { direct } = room;
  if (direct.answer || direct.pending) return <div className={styles.directFlow}>
    {direct.answer ? <>
      <p>{recovering ? '复制重连回执发给房主。连接恢复后会回到原座位。' : '复制回执发给房主。房主确认回执后即可入座。'}发送后请回到此页面。</p>
      <DirectCode key={direct.answer} value={direct.answer} kind="answer" />
    </> : <p role="status">正在建立直连…</p>}
    <div className={styles.actions}><button type="button" data-testid="direct-cancel" disabled={room.busy} onClick={() => {
      setInvite('');
      void direct.cancel();
    }}>{recovering ? '取消本次重连' : '取消加入'}</button></div>
  </div>;

  return <form className={styles.directFlow} onSubmit={event => {
    event.preventDefault();
    if (invite.trim()) void direct.join(invite.trim(), seat);
  }}>
    {recovering && <p>向房主索取新邀请，生成重连回执。</p>}
    <label>{recovering ? '重连邀请' : '房主邀请'}
      <textarea data-testid="direct-guest-invite" rows={2} required value={invite} placeholder="粘贴完整邀请"
        onChange={event => setInvite(event.target.value)} autoCapitalize="none" autoCorrect="off"
        autoComplete="off" spellCheck={false} dir="ltr" />
    </label>
    <div className={styles.actions}><button className={styles.primary} type="submit" data-testid={recovering ? 'direct-reconnect' : 'direct-join'}
      disabled={room.busy || !invite.trim()}>{recovering ? '生成重连回执' : '生成回执'}</button></div>
  </form>;
}

export function DirectHostInvites({ room, snapshot }: { room: Room; snapshot: RoomSnapshot }) {
  const [reply, setReply] = useState({ offer: '', value: '' });
  const { direct } = room;
  const waiting = snapshot.status === 'waiting';
  const seats = Object.values(snapshot.seats);
  const canInvite = seats.includes('disconnected') || (waiting && seats.includes('empty'));
  const answer = reply.offer === direct.offer ? reply.value : '';
  if (!canInvite) return null;

  return <section className={styles.directInvites} aria-label={waiting ? '直连邀请' : '恢复直连'}>
    <h2>{waiting ? '邀请玩家' : '恢复直连'}</h2>
    {direct.error && <p className={styles.directError} role="alert">{direct.error}</p>}
    <p>{waiting ? '每位玩家单独使用一份邀请。确认当前回执后，可以继续邀请下一位。' : '把新邀请发给离线玩家。确认回执后，玩家会回到原座位。'}</p>
    {direct.offer ? <>
      <DirectCode key={direct.offer} value={direct.offer} kind="invite" />
      <form className={styles.directFlow} onSubmit={event => {
        event.preventDefault();
        if (answer.trim()) void direct.accept(answer.trim());
      }}>
        <label>玩家回执
          <textarea data-testid="direct-host-answer" rows={2} required value={answer} placeholder="粘贴玩家发来的完整回执"
            onChange={event => setReply({ offer: direct.offer, value: event.target.value })} autoCapitalize="none"
            autoCorrect="off" autoComplete="off" spellCheck={false} dir="ltr" />
        </label>
        <div className={styles.actions}>
          <button className={styles.primary} type="submit" data-testid="direct-accept" disabled={room.busy || !answer.trim()}>确认回执</button>
          <button type="button" data-testid="direct-replace-invite" disabled={room.busy} onClick={() => void direct.invite()}>重新生成邀请</button>
        </div>
      </form>
    </> : <button type="button" data-testid="direct-generate-invite" disabled={room.busy}
      onClick={() => void direct.invite()}>{waiting ? '生成邀请' : '生成重连邀请'}</button>}
  </section>;
}
