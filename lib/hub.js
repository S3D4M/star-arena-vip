import { createGiftTracker, normalizeEvent, pointsFor } from './normalize.js';
import { picVersionFor, picsFor, rememberPics } from './pics.js';
import { DEFAULT_TIKTOK_USERNAME } from './live-user.js';

const MAX_PLAYERS = 250;
const MAX_RECENT = 120;
const LIKE_GOAL_BASE = 1000;
const FEVER_MS = 20000;
const FREEZE_MS = 10000;
const DOUBLE_MS = 15000;

export function giftValue(event) {
  const diamonds = Math.max(0, Number(event?.diamonds) || 0);
  const count = Math.max(1, Number(event?.count) || 1);
  return diamonds * count;
}

export function giftTier(value) {
  if (value >= 100) return 'big';
  if (value >= 10) return 'medium';
  if (value > 0) return 'small';
  return 'small';
}

function createHub() {
  const listeners = new Set();
  const players = new Map();
  const recent = [];
  const gifts = createGiftTracker();
  let seq = 0;
  let viewers = 0;
  let status = { t: 'status', live: false, message: `بانتظار بدء بث @${DEFAULT_TIKTOK_USERNAME} على تيك توك`, username: DEFAULT_TIKTOK_USERNAME };
  let username = DEFAULT_TIKTOK_USERNAME;
  let mediumFlip = 0;

  const show = {
    open: true,
    phase: 'open',
    startedAt: Date.now(),
    likeProgress: 0,
    likeGoal: LIKE_GOAL_BASE,
    feverUntil: 0,
    freezeUntil: 0,
    frozenId: null,
    doubleUntil: 0,
    doubleId: null,
    leaderId: null
  };

  function now() { return Date.now(); }

  function rankedPlayers() {
    return [...players.values()].sort((a, b) => (b.points - a.points) || (b.updatedAt - a.updatedAt));
  }

  function showState(at = now()) {
    return {
      open: true,
      phase: 'open',
      startedAt: show.startedAt,
      likeProgress: show.likeProgress,
      likeGoal: show.likeGoal,
      fever: at < show.feverUntil,
      feverUntil: show.feverUntil,
      frozenId: at < show.freezeUntil ? show.frozenId : null,
      freezeUntil: show.freezeUntil,
      doubleId: at < show.doubleUntil ? show.doubleId : null,
      doubleUntil: show.doubleUntil,
      leaderId: show.leaderId
    };
  }

  function snapshot() {
    return {
      t: 'snapshot',
      seq,
      viewers,
      status,
      username,
      players: rankedPlayers().slice(0, 40),
      recent: recent.slice(-40),
      show: showState()
    };
  }

  function emit(event) {
    seq += 1;
    const outbound = { ...event, seq, show: event.show || showState() };
    recent.push(outbound);
    if (recent.length > MAX_RECENT) recent.shift();
    const remembered = rememberPics(outbound);
    if (remembered) {
      outbound.picVer = remembered.version;
      if ((!outbound.pics || !outbound.pics.length) && remembered.urls.length) {
        outbound.pics = remembered.urls;
        outbound.pic = remembered.urls[0] || outbound.pic || '';
      }
    }
    for (const listener of listeners) {
      try { listener(outbound); } catch { /* a broken client must not stop the hub */ }
    }
    return outbound;
  }

  function touchPlayer(event) {
    if (!event.id || event.t === 'viewers' || event.t === 'status' || event.t === 'snapshot') return null;
    const id = String(event.id);
    const prev = players.get(id) || {
      id,
      username: event.username || '',
      name: event.name || event.username || 'مشاهد',
      pic: event.pic || '',
      pics: event.pics || [],
      picVer: event.picVer || 0,
      points: 0,
      status: 'new',
      createdAt: now()
    };
    if (event.username) prev.username = event.username;
    if (event.name) prev.name = event.name;
    const stored = picsFor(id);
    if (event.pic) prev.pic = event.pic;
    if (event.pics && event.pics.length) prev.pics = event.pics;
    else if (stored.length) {
      prev.pics = stored;
      prev.pic = stored[0];
    }
    prev.picVer = picVersionFor(id) || prev.picVer || 0;
    prev.updatedAt = now();
    if (event.t !== 'join') prev.status = 'participating';
    players.set(id, prev);
    if (players.size > MAX_PLAYERS) {
      const ranked = rankedPlayers().slice().reverse();
      while (players.size > MAX_PLAYERS && ranked.length) {
        const drop = ranked.shift();
        if (drop && drop.points === 0) players.delete(drop.id);
        else break;
      }
    }
    return prev;
  }

  function multiplierFor(player, at) {
    let mult = 1;
    if (at < show.feverUntil) mult *= 2;
    if (show.doubleId && String(show.doubleId) === String(player.id) && at < show.doubleUntil) mult *= 2;
    return Math.min(4, mult);
  }

  function isFrozen(player, at) {
    return show.frozenId && String(show.frozenId) === String(player.id) && at < show.freezeUntil;
  }

  function noteLeader() {
    const leader = rankedPlayers()[0];
    const nextId = leader && leader.points > 0 ? String(leader.id) : null;
    if (nextId && show.leaderId && nextId !== String(show.leaderId)) {
      emit({
        t: 'lead',
        id: leader.id,
        username: leader.username,
        name: leader.name,
        pic: leader.pic,
        pics: leader.pics,
        picVer: leader.picVer,
        points: leader.points,
        previousId: show.leaderId
      });
    }
    show.leaderId = nextId;
  }

  function applyGiftPower(event, player, at, previousLeaderId) {
    const value = giftValue(event);
    const tier = giftTier(value);
    event.giftValue = value;
    event.tier = tier;
    if (tier === 'small') {
      event.effect = 'spark';
      return;
    }
    if (tier === 'big') {
      event.effect = 'vip';
      return;
    }
    mediumFlip += 1;
    const canFreeze = previousLeaderId && String(previousLeaderId) !== String(player.id);
    if (canFreeze && mediumFlip % 2 === 1) {
      show.frozenId = String(previousLeaderId);
      show.freezeUntil = at + FREEZE_MS;
      event.effect = 'freeze';
      event.frozenId = show.frozenId;
    } else {
      show.doubleId = String(player.id);
      show.doubleUntil = at + DOUBLE_MS;
      event.effect = 'double';
    }
  }

  function addLikes(count, at) {
    show.likeProgress += Math.max(0, count);
    let triggered = false;
    while (show.likeProgress >= show.likeGoal) {
      show.likeProgress -= show.likeGoal;
      show.likeGoal = Math.min(3000, show.likeGoal + 250);
      show.feverUntil = at + FEVER_MS;
      triggered = true;
    }
    if (triggered) {
      emit({ t: 'fever', likeProgress: show.likeProgress, likeGoal: show.likeGoal, feverUntil: show.feverUntil });
    }
  }

  function resetArena(at = now()) {
    show.open = true;
    show.phase = 'open';
    show.startedAt = at;
    show.likeProgress = 0;
    show.likeGoal = LIKE_GOAL_BASE;
    show.feverUntil = 0;
    show.freezeUntil = 0;
    show.frozenId = null;
    show.doubleUntil = 0;
    show.doubleId = null;
    show.leaderId = null;
    for (const player of players.values()) {
      player.points = 0;
      player.status = 'new';
    }
    gifts.reset();
    mediumFlip = 0;
    return emit({ t: 'arena_reset' });
  }

  function tick(at = now()) {
    return showState(at);
  }

  function ingest(raw, { simulated = false } = {}) {
    tick();
    const normalized = normalizeEvent(raw);
    if (!normalized) return null;

    if (normalized.t === 'status') {
      status = { ...normalized, username: normalized.username || username };
      return emit(status);
    }
    if (normalized.t === 'viewers') {
      viewers = normalized.n;
      return emit({ t: 'viewers', n: viewers });
    }

    let event = { ...normalized, simulated: simulated || normalized.simulated === true };
    rememberPics(event);
    if (event.t === 'gift') {
      event = gifts.apply(event);
      if (!event || event.count <= 0) return null;
    }

    const at = now();
    const previousLeader = rankedPlayers()[0];
    const previousLeaderId = previousLeader && previousLeader.points > 0 ? previousLeader.id : null;
    const player = touchPlayer(event);
    let gained = pointsFor(event);
    if (player && gained > 0) {
      if (isFrozen(player, at)) {
        gained = 0;
        event.frozen = true;
      } else {
        gained *= multiplierFor(player, at);
      }
      player.points += gained;
    }
    if (player) {
      event.totalPoints = player.points;
      event.gained = gained;
      event.multiplier = player ? multiplierFor(player, at) : 1;
    }

    if (event.t === 'like') addLikes(Number(event.count) || 1, at);
    if ((event.t === 'gift' || event.t === 'envelope') && player) applyGiftPower(event, player, at, previousLeaderId);

    const outbound = emit(event);
    noteLeader();
    return outbound;
  }

  function setStatus(live, message, nextUsername = username) {
    username = nextUsername || '';
    return ingest({ t: 'status', live: !!live, message, username });
  }

  function resetBoard() {
    players.clear();
    recent.length = 0;
    gifts.reset();
    viewers = 0;
    mediumFlip = 0;
    show.open = true;
    show.phase = 'open';
    show.startedAt = now();
    show.likeProgress = 0;
    show.likeGoal = LIKE_GOAL_BASE;
    show.feverUntil = 0;
    show.freezeUntil = 0;
    show.frozenId = null;
    show.doubleUntil = 0;
    show.doubleId = null;
    show.leaderId = null;
  }

  return {
    ingest,
    setStatus,
    resetBoard,
    resetArena,
    snapshot,
    tick,
    showState,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get username() { return username; },
    get status() { return status; },
    get viewers() { return viewers; },
    get seq() { return seq; }
  };
}

const globalKey = '__starArenaHub';
export function getHub() {
  if (!globalThis[globalKey]) globalThis[globalKey] = createHub();
  return globalThis[globalKey];
}
