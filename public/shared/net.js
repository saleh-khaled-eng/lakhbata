// «لخبطة» — WebSocket client shared by the phone and display pages.
// Handles: join, auto-reconnect with backoff, server clock offset, latest snapshot.
//
//   const net = connect({ code, role, name, avatar, onState, onEvent, onStatus, onError });
//   net.send('answer', { text });     net.now()  → estimated server time in ms
//   net.state                         → latest snapshot (or null)
//   net.close()
//
// `net.pid` is this browser's SECRET seat key (sent only in `join`). The server never echoes it:
// every id in snapshots/events (players[].pid, you.pid, …) is a public seat id, so pages must
// compare ids from the server with each other (e.g. with `state.you.pid`), never with `net.pid`.
//
// Keep-alive: a `{"type":"hb"}` frame every 10 s is answered by the Cloudflare runtime itself
// (setWebSocketAutoResponse) without waking the room, and tells the server this phone is still
// there (a socket silent for ~25 s is dropped). Real `ping` frames (clock sync) are sent as a
// burst after connecting, then only every 60 s while a game is running.
//
// The server closes on purpose with 4000 (this seat was opened in another tab/device), 4003
// (kicked / room full / room locked) and 4004 (no such room): then there is no reconnect, the status becomes
// 'closed' and onError gets { code: 'replaced' | 'kicked' | 'room_full' | 'no_room' } once.

import { C2S, S2C, ROLE, PHASE } from './protocol.js';

const PID_KEY = 'lakhbata.pid';
const HEARTBEAT = '{"type":"hb"}';      // must match src/room.js HEARTBEAT_REQUEST byte for byte
const HEARTBEAT_EVERY_MS = 10_000;
const CLOCK_PING_EVERY_MS = 60_000;
const SILENCE_RECONNECT_MS = 32_000;    // nothing received for this long → the socket is dead
const FINAL_CLOSE = {
  4000: { code: 'replaced', message: 'اللعبة اتفتحت في تبويب أو جهاز تاني' },
  4003: { code: 'kicked', message: 'خرجت من اللوحة' },
  4004: { code: 'no_room', message: 'مفيش لوحة بالرقم ده' },
};
const FINAL_ERRORS = new Set(['kicked', 'room_full', 'locked', 'no_room']);

export function getPid() {
  let pid = null;
  try { pid = localStorage.getItem(PID_KEY); } catch {}
  if (!pid) {
    pid = 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
    try { localStorage.setItem(PID_KEY, pid); } catch {}
  }
  return pid;
}

export function connect({
  code,
  role = ROLE.PLAYER,
  name = '',
  avatar = 0,
  onState = () => {},
  onEvent = () => {},
  onStatus = () => {},   // 'connecting' | 'open' | 'reconnecting' | 'closed'
  onError = () => {},    // server `error` frames: { code, message }
} = {}) {
  const pid = role === ROLE.DISPLAY ? 'd_' + getPid().slice(2) : getPid();
  let ws = null;
  let closed = false;
  let attempt = 0;
  let offset = 0;          // serverNow − Date.now()
  let bestRtt = Infinity;
  let pingTimer = null;
  let retryTimer = null;
  let finalError = null;   // a server error that ends this session (kicked / room_full / no_room)
  let lastRx = 0;
  let lastHb = 0;
  let lastClockPing = 0;

  const api = {
    pid,
    state: null,
    status: 'connecting',
    now: () => Date.now() + offset,
    send(type, payload = {}) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type, ...payload }));
        return true;
      }
      return false;
    },
    close() {
      closed = true;
      clearInterval(pingTimer);
      clearTimeout(retryTimer);
      if (ws) try { ws.close(); } catch {}
      setStatus('closed');
    },
  };

  function setStatus(s) {
    if (api.status === s) return;
    api.status = s;
    try { onStatus(s); } catch (e) { console.error(e); }
  }

  function ping() {
    lastClockPing = lastHb = Date.now();   // a real ping is also a heartbeat
    api.send(C2S.PING, { t: Date.now() });
  }

  function heartbeat() {
    lastHb = Date.now();
    if (ws && ws.readyState === WebSocket.OPEN) try { ws.send(HEARTBEAT); } catch {}
  }

  function gameRunning() {
    const ph = api.state && api.state.phase;
    return !!ph && ph !== PHASE.LOBBY && ph !== PHASE.FINAL;
  }

  /** Stop for good after a deliberate server close; report it once. */
  function finish(err) {
    closed = true;
    clearInterval(pingTimer);
    clearTimeout(retryTimer);
    setStatus('closed');
    if (err && !finalError) {
      finalError = err;
      try { onError(err); } catch (e) { console.error(e); }
    }
  }

  function open() {
    if (closed) return;
    setStatus(attempt === 0 ? 'connecting' : 'reconnecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}/ws/${encodeURIComponent(code)}`);

    const sock = ws;
    sock.addEventListener('open', () => {
      attempt = 0;
      bestRtt = Infinity;
      lastRx = lastHb = Date.now();
      api.send(C2S.JOIN, { role, pid, name, avatar });
      setStatus('open');
      ping();
      clearInterval(pingTimer);
      let n = 0;
      // a quick burst to settle the clock, then a cheap heartbeat + a rare clock ping in games
      pingTimer = setInterval(() => {
        if (sock !== ws || sock.readyState !== WebSocket.OPEN) return;
        n++;
        const now = Date.now();
        if (now - lastRx > SILENCE_RECONNECT_MS) {   // dead socket: do not wait for its close event
          try { sock.close(); } catch {}
          retry();
          return;
        }
        if (n < 6 || (gameRunning() && now - lastClockPing >= CLOCK_PING_EVERY_MS)) ping();
        else if (now - lastHb >= HEARTBEAT_EVERY_MS) heartbeat();
      }, 1000);
    });

    sock.addEventListener('message', (ev) => {
      lastRx = Date.now();
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      try {
        if (msg.type === S2C.PONG) {
          const rtt = Date.now() - msg.t;
          if (rtt >= 0 && rtt <= bestRtt + 30) {
            bestRtt = Math.min(bestRtt, rtt);
            offset = msg.serverNow + rtt / 2 - Date.now();
          }
        } else if (msg.type === S2C.STATE) {
          if (bestRtt === Infinity && typeof msg.serverNow === 'number') {
            offset = msg.serverNow - Date.now();
          }
          api.state = msg;
          onState(msg);
        } else if (msg.type === S2C.EVENT) {
          onEvent(msg);
        } else if (msg.type === S2C.ERROR) {
          if (FINAL_ERRORS.has(msg.code)) {
            if (!finalError) { finalError = msg; onError(msg); }
          } else {
            onError(msg);
          }
        }
      } catch (e) {
        console.error(e);
      }
    });

    const retry = (ev) => {
      if (sock !== ws) return;   // an older socket closing late
      clearInterval(pingTimer);
      if (closed) return;
      const deliberate = ev && FINAL_CLOSE[ev.code];
      if (deliberate || finalError) {
        let err = deliberate ? { ...deliberate } : null;
        if (ev && ev.code === 4003 && ev.reason === 'room_full') err = { code: 'room_full', message: 'اللوحة مليانة' };
        if (ev && ev.code === 4003 && ev.reason === 'locked') err = { code: 'locked', message: 'صاحب اللعبة قفل الغرفة' };
        finish(finalError ? null : err);
        return;
      }
      setStatus('reconnecting');
      attempt++;
      const delay = Math.min(4000, 300 * 2 ** Math.min(attempt, 4)) + Math.random() * 200;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(open, delay);
    };
    sock.addEventListener('close', retry);
    sock.addEventListener('error', () => { try { sock.close(); } catch {} });
  }

  // come back fast when the phone wakes up or the tab is shown again
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || closed) return;
    if (!ws || ws.readyState > WebSocket.OPEN) {
      clearTimeout(retryTimer);
      attempt = 0;
      open();
    } else if (ws.readyState === WebSocket.OPEN) {
      if (Date.now() - lastRx > SILENCE_RECONNECT_MS) {
        const old = ws;
        try { old.close(); } catch {}
        clearTimeout(retryTimer);
        attempt = 0;
        open();      // the old socket's late close event is ignored (sock !== ws)
      } else {
        ping();      // re-sync the clock after the phone slept
      }
    }
  });

  open();
  return api;
}
