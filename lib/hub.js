import { createGiftTracker, normalizeEvent, pointsFor } from './normalize.js';
import { rememberPics } from './pics.js';
import { DEFAULT_TIKTOK_USERNAME } from './live-user.js';

const MAX_PLAYERS = 250;
const MAX_RECENT = 120;
const LIKE_GOAL_BASE = 1000;
const FEVER_MS = 20000;
const FREEZE_MS = 10000;
const DOUBLE_MS = 15000;
const SPOTLIGHT_MS = 6000;
const FINALE_SEC = 15;
const DEFAULT_ROUND_SEC = 150;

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
  const hall = new Map();
  let seq = 0;
  let viewers = 0;
  let status = { t: 'status', live: false, message: `بانتظار بدء بث @${DEFAULT_TIKTOK_USERNAME} على تيك توك`, username: DEFAULT_TIKTOK_USERNAME };
  let username = DEFAULT_TIKTOK_USERNAME;
  let clock = null;
  let mediumFlip = 0;

  const show = {
    round: 1,
    durationSec: DEFAULT_ROUND_SEC,
    startedAt: Date.now(),
    endsAt: Date.now() + DEFAULT_ROUND_SEC * 1000,
    phase: 'live',
    finaleSent: false,
    spotlightUntil: 0,
    likeProgress: 0,
    likeGoal: LIKE_GOAL_BASE,
    feverUntil: 0,
    freezeUntil: 0,
    frozenId: null,
    doubleUntil: 0,
    doubleId: null,
    leaderId: null,
    winner: null
  };

  function now() { return Date.now(); }

  function rankedPlayers() {
    return [...players.values()].sort((a, b) => (b.points - a.points) || (b.updatedAt - a.updatedAt));
  }

  function hallList() {
    return [...hall.values()].sort((a, b) => b.wins - a.wins || b.lastWinAt - a.lastWinAt).slice(0, 5);
  }

  function showState(at = now()) {
    return {
      round: show.round,
      durationSec: show.durationSec,
      startedAt: show.startedAt,
      endsAt: show.endsAt,
      phase: show.phase,
      spotlightUntil: show.spotlightUntil,
      remainingMs: Math.max(0, (show.phase === 'spotlight' ? show.spotlightUntil : show.endsAt) - at),
      likeProgress: show.likeProgress,
      likeGoal: show.likeGoal,
      fever: at < show.feverUntil,
      feverUntil: show.feverUntil,
      frozenId: at < show.freezeUntil ? show.frozenId : null,
      freezeUntil: show.freezeUntil,
      doubleId: at < show.doubleUntil ? show.doubleId : null,
      doubleUntil: show.doubleUntil,
      leaderId: show.leaderId,
      winner: show.winner,
      hall: hallList()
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
    rememberPics(outbound);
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
      points: 0,
      wins: hall.get(id)?.wins || 0,
      status: 'new',
      createdAt: now()
    };
    if (event.username) prev.username = event.username;
    if (event.name) prev.name = event.name;
    if (event.pic) prev.pic = event.pic;
    if (event.pics && event.pics.length) prev.pics = event.pics;
    prev.wins = hall.get(id)?.wins || prev.wins || 0;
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

  function startRound(at = now(), { increment = false } = {}) {
    if (increment) show.round += 1;
    show.phase = 'live';
    show.finaleSent = false;
    show.startedAt = at;
    show.endsAt = at + show.durationSec * 1000;
    show.spotlightUntil = 0;
    show.winner = null;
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
    return emit({ t: 'round_start', round: show.round, endsAt: show.endsAt, durationSec: show.durationSec });
  }

  function finishRound(at = now()) {
    if (show.phase === 'spotlight') return null;
    const leader = rankedPlayers()[0];
    const winner = leader && leader.points > 0 ? {
      id: leader.id,
      username: leader.username,
      name: leader.name,
      pic: leader.pic,
      pics: leader.pics,
      points: leader.points,
      wins: 0
    } : null;
    if (winner) {
      const prev = hall.get(String(winner.id)) || { id: winner.id, wins: 0 };
      prev.wins += 1;
      prev.name = winner.name;
      prev.username = winner.username;
      prev.pic = winner.pic;
      prev.pics = winner.pics;
      prev.lastWinAt = at;
      hall.set(String(winner.id), prev);
      winner.wins = prev.wins;
      const player = players.get(String(winner.id));
      if (player) player.wins = prev.wins;
    }
    show.phase = 'spotlight';
    show.spotlightUntil = at + SPOTLIGHT_MS;
    show.winner = winner;
    return emit({ t: 'round_end', round: show.round, winner, hall: hallList() });
  }

  function tick(at = now()) {
    if (show.phase === 'spotlight') {
      if (at >= show.spotlightUntil) startRound(at, { increment: true });
      return showState(at);
    }
    const remaining = show.endsAt - at;
    if (show.phase === 'live' && remaining <= FINALE_SEC * 1000 && remaining > 0 && !show.finaleSent) {
      show.phase = 'finale';
      show.finaleSent = true;
      emit({ t: 'finale', seconds: Math.max(1, Math.ceil(remaining / 1000)) });
    }
    if (at >= show.endsAt) finishRound(at);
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

  function setDuration(seconds) {
    const next = Math.max(60, Math.min(300, Math.round(Number(seconds) || DEFAULT_ROUND_SEC)));
    show.durationSec = next;
    if (show.phase !== 'spotlight') {
      const elapsed = now() - show.startedAt;
      show.endsAt = show.startedAt + next * 1000;
      if (show.endsAt <= now()) show.endsAt = now() + 15000;
      if (elapsed >= 0 && show.phase === 'finale' && show.endsAt - now() > FINALE_SEC * 1000) {
        show.phase = 'live';
        show.finaleSent = false;
      }
    }
    return emit({ t: 'round_config', durationSec: show.durationSec, endsAt: show.endsAt });
  }

  function resetBoard() {
    players.clear();
    recent.length = 0;
    gifts.reset();
    hall.clear();
    viewers = 0;
    mediumFlip = 0;
    show.round = 1;
    show.durationSec = DEFAULT_ROUND_SEC;
    show.startedAt = now();
    show.endsAt = show.startedAt + show.durationSec * 1000;
    show.phase = 'live';
    show.finaleSent = false;
    show.spotlightUntil = 0;
    show.likeProgress = 0;
    show.likeGoal = LIKE_GOAL_BASE;
    show.feverUntil = 0;
    show.freezeUntil = 0;
    show.frozenId = null;
    show.doubleUntil = 0;
    show.doubleId = null;
    show.leaderId = null;
    show.winner = null;
  }

  function startClock() {
    if (clock || process.env.NODE_TEST_CONTEXT) return;
    clock = setInterval(() => { try { tick(); } catch { /* keep the arena alive */ } }, 500);
    clock.unref?.();
  }

  startClock();

  return {
    ingest,
    setStatus,
    resetBoard,
    snapshot,
    tick,
    finishRound,
    startRound,
    setDuration,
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
