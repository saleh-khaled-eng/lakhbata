// «لخبطة» — GameRoom Durable Object: a thin adapter around src/game/engine.js.
// Responsibilities: WebSocket Hibernation API, persisting the state after every change,
// one alarm for the next phase deadline / host handover / heartbeat sweep / idle cleanup,
// frame delivery, per-socket rate limiting.
//
// Socket attachment (serializeAttachment, survives hibernation):
//   { role: 'player'|'display'|null, id: public seat id|null, sec: client secret|null,
//     seen: ms of the last frame, tk/tt: rate-limit bucket, closed: true once we closed it }
// The client secret (`pid` in `join`) only ever lives here and in state.players[].secret;
// every outgoing frame uses the public seat id.
//
// Close codes: 4000 replaced by a newer socket of the same seat · 4001 heartbeat timeout ·
// 4003 kicked / room full / room locked · 1013 room has too many sockets · 4004 no such room · 1008 rate limited · 1009 frame too large ·
// 1003 binary frame.
import { DurableObject } from 'cloudflare:workers';
import { CATEGORIES } from '../questions/index.js';
import { ROLE, S2C, C2S, PHASE } from '../public/shared/protocol.js';
import { prepareBank, catalogOf } from './game/bank.js';
import { parseFrame, MAX_FRAME_BYTES } from './game/validate.js';
import {
  createState, join, disconnect, handle, advance, nextDeadline, mergeResults, newResult,
  snapshotBase, personalize, roomInfo, findPlayer, STATE_VERSION,
} from './game/engine.js';

const BANK = prepareBank(CATEGORIES);
const CATALOG = catalogOf(BANK);
const STATE_KEY = 'state';
const ACTIVITY_KEY = 'lastActivity';

export const IDLE_TTL_MS = 6 * 60 * 60 * 1000;   // forget a room 6 h after the last socket left
export const IDLE_MIN_MS = 60_000;               // never schedule an idle check sooner than this
export const HEARTBEAT_TIMEOUT_MS = 25_000;      // a socket silent this long is treated as gone
export const LOBBY_SWEEP_MS = 30_000;            // heartbeat sweep cadence in lobby/final (only while players are connected)
export const GAME_SWEEP_MIN_MS = 5_000;          // closest heartbeat sweep during a game
const ACTIVITY_PERSIST_MS = 60 * 60 * 1000;      // refresh the stored lastActivity hourly while sockets are open
export const MAX_SOCKETS = 40;                   // open sockets per room (16 players + displays + joiners)
export const RATE_BURST = 30;                    // token bucket per socket: burst …
export const RATE_PER_SEC = 10;                  // … refill per second; past −RATE_BURST the socket is closed
// Cheap keep-alive answered by the runtime itself (setWebSocketAutoResponse) without waking the
// object. Must match public/shared/net.js byte for byte.
export const HEARTBEAT_REQUEST = '{"type":"hb"}';
export const HEARTBEAT_RESPONSE = '{"type":"hb"}';
const ACTIVE_PHASES = new Set([PHASE.COUNTDOWN, PHASE.QUESTION, PHASE.REVEAL, PHASE.LEADERBOARD]);

function randomSeed() {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0];
}

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.state = null;
    this.lastActivity = 0;
    this.storedActivity = 0;
    this.alarmAt = null;
    try {
      if (typeof WebSocketRequestResponsePair === 'function' && typeof ctx.setWebSocketAutoResponse === 'function') {
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT_REQUEST, HEARTBEAT_RESPONSE));
      }
    } catch (err) {
      console.error('setWebSocketAutoResponse', err && err.stack || err);
    }
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get(STATE_KEY);
      if (saved && saved.v === STATE_VERSION) this.state = saved;
      const stored = await ctx.storage.get(ACTIVITY_KEY);
      this.lastActivity = this.storedActivity = stored || Date.now();
      const alarm = await ctx.storage.getAlarm();
      this.alarmAt = alarm == null ? null : alarm;
      if (this.state) {
        // After a restart (deploy, eviction) seats may still say connected although their socket
        // is gone and webSocketClose never ran: reconcile against the sockets that really exist.
        const now = Date.now();
        await this.commit(this.reconcile(now), now);
      } else if (saved) {
        // state from an older STATE_VERSION: this room is gone
        await ctx.storage.deleteAll();
      }
    });
  }

  // ───────────── RPC from the Worker ─────────────

  /** Create the room. Returns false when this code is already in use. */
  async init({ code, speed = 1 }) {
    if (this.state) return false;
    const now = Date.now();
    this.state = createState({ code, now, seed: randomSeed(), speed });
    this.lastActivity = now;
    await this.persist();
    await this.schedule(now);
    return true;
  }

  async info() {
    return this.state ? roomInfo(this.state) : { exists: false };
  }

  // ───────────── WebSocket ─────────────

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('expected websocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.makeRoom();
    this.accept(server, Date.now());
    if (!this.state) {
      this.sendTo(server, { type: S2C.ERROR, code: 'no_room', message: 'مفيش لعبة بالرقم ده' });
      this.setAtt(server, { closed: true });
      try { server.close(4004, 'no_room'); } catch {}
    } else {
      await this.schedule(Date.now());   // a new socket counts as activity / needs a heartbeat sweep
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Keep the room under MAX_SOCKETS by closing the quietest socket that holds no seat: first
   * one that never joined, then a display. Seated players (at most 16) are never closed here.
   */
  makeRoom() {
    let live = this.liveSockets();
    while (live.length >= MAX_SOCKETS) {
      const free = live.filter(({ a }) => !a.role);
      const pool = free.length ? free : live.filter(({ a }) => a.role === ROLE.DISPLAY);
      if (!pool.length) return;
      const { ws } = pool.reduce((x, y) => ((y.a.seen || 0) < (x.a.seen || 0) ? y : x));
      this.setAtt(ws, { closed: true });
      try { ws.close(1013, 'too many sockets'); } catch {}
      live = live.filter((x) => x.ws !== ws);
    }
  }

  /** Accept a server-side socket (split out of fetch so tests can drive it). */
  accept(ws, now) {
    this.ctx.acceptWebSocket(ws);
    ws.serializeAttachment({ role: null, id: null, sec: null, seen: now });
  }

  async webSocketMessage(ws, raw) {
    const now = Date.now();
    const a = this.att(ws);
    if (a.closed) return;
    if (typeof raw !== 'string') return this.drop(ws, 1003, 'binary frames are not supported', now);
    if (raw.length > MAX_FRAME_BYTES) return this.drop(ws, 1009, 'frame too large', now);
    // token bucket + last-seen, kept in the attachment so they survive hibernation
    const elapsed = Math.max(0, now - (a.tt ?? now));
    const tokens = Math.min(RATE_BURST, (a.tk ?? RATE_BURST) + (elapsed * RATE_PER_SEC) / 1000) - 1;
    this.setAtt(ws, { ...a, tk: tokens, tt: now, seen: now });
    if (tokens < -RATE_BURST) return this.drop(ws, 1008, 'rate limited', now);
    if (tokens < 0) return;   // over the limit: ignored (no reply, no storage write)
    if (raw === HEARTBEAT_REQUEST) {   // only reaches us if the runtime auto-response is unavailable
      this.sendRaw(ws, HEARTBEAT_RESPONSE);
      return;
    }
    try {
      await this.onMessage(ws, raw, now);
    } catch (err) {
      // a bad frame (or a bug) must never take the room down
      console.error('webSocketMessage', err && err.stack || err);
      this.sendTo(ws, { type: S2C.ERROR, code: 'bad_request', message: 'حصلت مشكلة في السيرفر' });
    }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(1000, 'bye'); } catch {}
    await this.onGone(ws);
  }

  async webSocketError(ws) {
    await this.onGone(ws);
  }

  async alarm() {
    this.alarmAt = null;   // this alarm is consumed
    const now = Date.now();
    if (!this.state) {
      await this.ctx.storage.deleteAll();
      return;
    }
    try {
      const swept = this.sweep(now);
      if (this.liveSockets().length === 0 && now - this.lastActivity >= IDLE_TTL_MS) {
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        this.state = null;
        return;
      }
      await this.commit(mergeResults(swept, advance(this.state, now)), now);
    } catch (err) {
      console.error('alarm', err && err.stack || err);
      // back off instead of retrying in a tight loop
      this.alarmAt = Date.now() + 5000;
      await this.ctx.storage.setAlarm(this.alarmAt);
    }
  }

  // ───────────── internals ─────────────

  async onMessage(ws, raw, now) {
    const msg = parseFrame(raw);
    if (msg.error) {
      this.sendTo(ws, { type: S2C.ERROR, code: 'bad_request', message: msg.error });
      return;
    }
    if (msg.type === C2S.PING) {
      this.sendTo(ws, { type: S2C.PONG, t: msg.t, serverNow: Date.now() });
      return;
    }
    if (!this.state) {
      this.sendTo(ws, { type: S2C.ERROR, code: 'no_room', message: 'مفيش لعبة بالرقم ده' });
      this.setAtt(ws, { closed: true });
      try { ws.close(4004, 'no_room'); } catch {}
      return;
    }
    const a = this.att(ws);
    const swept = this.sweep(now);   // close silent sockets, fix stale `connected`

    if (msg.type === C2S.JOIN) {
      if (a.role && (a.sec !== msg.pid || a.role !== msg.role)) {
        this.sendTo(ws, { type: S2C.ERROR, code: 'bad_request', message: 'already joined' });
        await this.commit(swept, now);
        return;
      }
      const pre = mergeResults(swept, advance(this.state, now));
      const res = join(this.state, msg, now);
      if (res.error) {
        await this.commit(pre, now);
        this.sendTo(ws, { type: S2C.ERROR, ...res.error });
        if (res.error.code === 'kicked' || res.error.code === 'room_full' || res.error.code === 'locked') {
          this.setAtt(ws, { closed: true });
          try { ws.close(4003, res.error.code); } catch {}
        }
        return;
      }
      this.setAtt(ws, { ...this.att(ws), role: msg.role, id: res.seat, sec: msg.pid, seen: now });
      // the same seat (or the same display) on another socket: the new one takes over
      for (const { ws: other, a: oa } of this.liveSockets()) {
        if (other === ws || oa.role !== msg.role) continue;
        const same = msg.role === ROLE.PLAYER ? oa.id === res.seat : oa.sec === msg.pid;
        if (same) {
          this.setAtt(other, { closed: true });
          try { other.close(4000, 'replaced'); } catch {}
        }
      }
      await this.commit(mergeResults(pre, res, advance(this.state, now)), now, { force: true });
      return;
    }

    if (!a.role) {
      this.sendTo(ws, { type: S2C.ERROR, code: 'bad_request', message: 'join first' });
      await this.commit(swept, now);
      return;
    }
    const pre = mergeResults(swept, advance(this.state, now));
    const res = handle(this.state, msg, { pid: a.id, role: a.role, now, bank: BANK });
    if (res.error) this.sendTo(ws, { type: S2C.ERROR, ...res.error });
    await this.commit(mergeResults(pre, { ...res, error: null }, advance(this.state, now)), now);
  }

  async onGone(ws) {
    const a = this.att(ws);
    if (a.closed) return;   // we closed it ourselves and already handled it
    this.setAtt(ws, { closed: true });
    if (!this.state) return;
    const now = Date.now();
    await this.commit(this.reconcile(now), now);
  }

  /** Close a socket for misbehaving and release its seat. */
  async drop(ws, code, reason, now) {
    this.setAtt(ws, { closed: true });
    try { ws.close(code, reason); } catch {}
    if (this.state) await this.commit(this.reconcile(now), now);
  }

  /** Close sockets silent for longer than HEARTBEAT_TIMEOUT_MS, then reconcile seats. */
  sweep(now) {
    for (const { ws, a } of this.liveSockets()) {
      if (now - this.lastSeen(ws, a) > HEARTBEAT_TIMEOUT_MS) {
        this.setAtt(ws, { closed: true });
        try { ws.close(4001, 'heartbeat timeout'); } catch {}
      }
    }
    return this.reconcile(now);
  }

  /** Every seat marked connected without a live socket becomes disconnected. */
  reconcile(now) {
    let res = newResult();
    if (!this.state) return res;
    const live = new Set();
    for (const { a } of this.liveSockets()) if (a.role === ROLE.PLAYER && a.id) live.add(a.id);
    for (const p of this.state.players.slice()) {
      if (p.connected && !live.has(p.pid)) res = mergeResults(res, disconnect(this.state, p.pid, now));
    }
    return res;
  }

  /** Last time the client was heard from: a real frame, or a runtime-answered heartbeat. */
  lastSeen(ws, a) {
    let t = a.seen || 0;
    try {
      const d = this.ctx.getWebSocketAutoResponseTimestamp && this.ctx.getWebSocketAutoResponseTimestamp(ws);
      if (d) t = Math.max(t, +d);
    } catch { /* not supported */ }
    return t;
  }

  /** Persist, deliver events, broadcast snapshots and re-arm the alarm (only if it must move). */
  async commit(res, now, { force = false } = {}) {
    if (res.changed || force) {
      this.lastActivity = now;
      await this.persist();
    }
    for (const ev of res.events) this.deliver(ev);
    if (res.changed || force) this.broadcast(now);
    for (const c of res.closes) {
      for (const ws of this.socketsOf(c.pid)) {
        this.setAtt(ws, { closed: true });
        try { ws.close(c.code, c.reason); } catch {}
      }
    }
    await this.schedule(now);
  }

  async persist() {
    await this.ctx.storage.put({ [STATE_KEY]: this.state, [ACTIVITY_KEY]: this.lastActivity });
    this.storedActivity = this.lastActivity;
  }

  /**
   * One alarm covers: the next game deadline (exact), a heartbeat sweep while players are
   * connected (game: when the quietest socket would time out, ≥ 5 s away; lobby/final: every
   * 60 s), and idle cleanup (open sockets count as activity; never sooner than 60 s).
   * An alarm already set earlier than needed is kept (it just re-evaluates when it fires), so
   * ordinary messages do not rewrite the alarm.
   */
  async schedule(now) {
    if (!this.state) return;
    const live = this.liveSockets();
    if (live.length) {
      this.lastActivity = Math.max(this.lastActivity, now);
      if (now - this.storedActivity >= ACTIVITY_PERSIST_MS) await this.writeActivity();
    } else if (this.storedActivity < this.lastActivity) {
      await this.writeActivity();   // the last socket just left: remember when
    }
    let t = Infinity;
    const dl = nextDeadline(this.state);
    if (dl) t = dl <= now ? now + 1000 : dl;   // a due deadline was just processed; never re-fire at once
    const seated = live.filter(({ a }) => a.role === ROLE.PLAYER && a.id);
    if (seated.length) {
      if (ACTIVE_PHASES.has(this.state.phase)) {
        const quietest = Math.min(...seated.map(({ ws, a }) => this.lastSeen(ws, a)));
        t = Math.min(t, Math.max(quietest + HEARTBEAT_TIMEOUT_MS + 1000, now + GAME_SWEEP_MIN_MS));
      } else {
        t = Math.min(t, now + LOBBY_SWEEP_MS);
      }
    }
    const idle = live.length ? now + IDLE_TTL_MS : Math.max(this.lastActivity + IDLE_TTL_MS, now + IDLE_MIN_MS);
    t = Math.max(Math.min(t, idle), now + 20);
    if (this.alarmAt !== null && this.alarmAt > now && this.alarmAt <= t) return;
    this.alarmAt = t;
    await this.ctx.storage.setAlarm(t);
  }

  async writeActivity() {
    await this.ctx.storage.put(ACTIVITY_KEY, this.lastActivity);
    this.storedActivity = this.lastActivity;
  }

  att(ws) {
    try { return ws.deserializeAttachment() || {}; } catch { return {}; }
  }

  setAtt(ws, a) {
    try { ws.serializeAttachment(a); } catch { /* socket gone */ }
  }

  /** Sockets we have not closed: [{ ws, a }]. */
  liveSockets() {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (!a.closed) out.push({ ws, a });
    }
    return out;
  }

  socketsOf(id) {
    return this.liveSockets().filter(({ a }) => a.role === ROLE.PLAYER && a.id === id).map(({ ws }) => ws);
  }

  deliver(ev) {
    const data = JSON.stringify(ev.frame);
    for (const { ws, a } of this.liveSockets()) {
      if (!a.role) continue;
      const mine = a.role === ROLE.PLAYER && a.id === ev.pid;
      if (ev.to === 'pid' && !mine) continue;
      if (ev.to === 'others' && mine) continue;
      this.sendRaw(ws, data);
    }
  }

  broadcast(now) {
    const base = snapshotBase(this.state, now, CATALOG);
    let displayFrame = null;
    for (const { ws, a } of this.liveSockets()) {
      if (!a.role) continue;
      if (a.role === ROLE.DISPLAY || !findPlayer(this.state, a.id)) {
        displayFrame ||= JSON.stringify(personalize(base, this.state, null));
        this.sendRaw(ws, displayFrame);
      } else {
        this.sendRaw(ws, JSON.stringify(personalize(base, this.state, { role: a.role, pid: a.id })));
      }
    }
  }

  sendTo(ws, frame) {
    this.sendRaw(ws, JSON.stringify(frame));
  }

  sendRaw(ws, data) {
    try { ws.send(data); } catch { /* socket already closing */ }
  }
}
