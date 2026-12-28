import { isValidUsername } from './normalize.js';
import { getHub } from './hub.js';
import { DEFAULT_TIKTOK_USERNAME, OFFLINE_RETRY_MS, friendlyConnectMessage, isWaitingForLiveError, migrateLiveUsername, resolveLiveUsername } from './live-user.js';

const EVENTS = [
  'chat', 'gift', 'like', 'follow', 'share', 'member', 'social', 'emote',
  'roomUser', 'envelope', 'subNotify', 'superFan', 'superFanJoin', 'superFanBox',
  'questionNew', 'streamEnd'
];

function errText(error) {
  if (!error) return 'خطأ غير معروف';
  if (typeof error === 'string') return error;
  return error.message || error.info || String(error);
}

async function defaultLoadConnector() {
  const lib = await import('tiktok-live-connector');
  const ConnClass = lib.TikTokLiveConnection;
  if (!ConnClass) throw new Error('TikTokLiveConnection غير موجود في المكتبة');
  return ConnClass;
}

export function createTikTokSession(deps = {}) {
  const hub = deps.hub || getHub();
  const loadConnector = deps.loadConnector || defaultLoadConnector;
  const retryDelay = deps.retryDelay;
  const enableWatchdogs = deps.enableWatchdogs ?? !process.env.NODE_TEST_CONTEXT;
  const autoStart = deps.autoStart ?? (
    !process.env.NODE_TEST_CONTEXT &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  );

  let conn = null;
  let state = 'idle';
  let attempts = 0;
  let retryTimer = null;
  let generation = 0;
  let lastAnyAt = Date.now();
  let username = '';
  let paused = false;
  let ConnClass = null;
  let loadError = '';

  async function resolveConnector() {
    if (ConnClass) return ConnClass;
    try {
      ConnClass = await loadConnector();
      return ConnClass;
    } catch (error) {
      loadError = errText(error);
      throw error;
    }
  }

  function clearRetry() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function backoff(offline = false) {
    attempts += 1;
    if (typeof retryDelay === 'function') return retryDelay({ attempts, offline });
    if (typeof retryDelay === 'number') return retryDelay;
    if (offline) return OFFLINE_RETRY_MS;
    if (attempts <= 2) return 2500;
    if (attempts <= 5) return 6000;
    return 12000;
  }

  function schedule(ms) {
    if (paused) return;
    clearRetry();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      startConnect().catch(() => {});
    }, ms);
  }

  async function drop(reason) {
    const current = conn;
    conn = null;
    generation += 1;
    state = 'down';
    if (current) {
      try {
        const result = current.disconnect();
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch { /* ignore */ }
    }
    if (paused) {
      hub.setStatus(false, 'تم قطع الاتصال ببث تيك توك', username);
      return;
    }
    const wait = backoff();
    hub.setStatus(false, `${reason} — إعادة المحاولة خلال ${Math.round(wait / 1000)} ث`, username);
    schedule(wait);
  }

  async function startConnect() {
    if (paused || !username) return;
    if (state === 'connecting' || state === 'connected') return;
    clearRetry();
    state = 'connecting';
    const myGen = ++generation;
    hub.setStatus(false, `جارٍ الاتصال ببث @${username}…`, username);

    let Connection;
    try {
      Connection = await resolveConnector();
    } catch {
      state = 'down';
      hub.setStatus(false, 'تعذّر تحميل موصل تيك توك: ' + loadError, username);
      schedule(backoff());
      return;
    }

    const options = {
      processInitialData: false,
      enableExtendedGiftInfo: true,
      fetchRoomInfoOnConnect: true
    };
    if (process.env.EULER_API_KEY) options.apiKey = process.env.EULER_API_KEY;

    const connection = new Connection(username, options);
    conn = connection;
    const alive = () => conn === connection && generation === myGen;

    const onEvent = (name) => connection.on(name, (data) => {
      if (!alive()) return;
      lastAnyAt = Date.now();
      try { hub.ingest({ type: name, ...(data || {}) }); } catch { /* keep the socket alive */ }
    });
    EVENTS.forEach(onEvent);

    connection.on('connected', () => {
      if (!alive()) return;
      state = 'connected';
      attempts = 0;
      lastAnyAt = Date.now();
      hub.setStatus(true, `متصل ببث تيك توك @${username}`, username);
    });
    connection.on('disconnected', () => {
      if (alive() && state === 'connected') drop('انقطع اتصال بث تيك توك');
    });
    connection.on('streamEnd', () => {
      if (alive()) drop('انتهى بث تيك توك');
    });
    connection.on('error', (error) => {
      if (!alive()) return;
      // Decode/sign warnings should not tear down a healthy socket.
      if (state === 'connected') return;
      hub.setStatus(false, friendlyConnectMessage(username, errText(error)), username);
    });

    try {
      await connection.connect();
      if (!alive()) {
        try { connection.disconnect(); } catch { /* ignore */ }
        return;
      }
      if (state !== 'connected') {
        state = 'connected';
        attempts = 0;
        lastAnyAt = Date.now();
        hub.setStatus(true, `متصل ببث تيك توك @${username}`, username);
      }
    } catch (error) {
      if (!alive()) return;
      conn = null;
      state = 'down';
      const message = errText(error);
      const waiting = isWaitingForLiveError(message);
      const wait = backoff(waiting);
      hub.setStatus(false, friendlyConnectMessage(username, message), username);
      schedule(wait);
    }
  }

  async function connect(nextUsername) {
    const cleaned = String(nextUsername || '').trim()
      ? migrateLiveUsername(nextUsername)
      : resolveLiveUsername('');
    if (!isValidUsername(cleaned)) {
      const error = new Error('اسم المستخدم غير صالح');
      error.status = 400;
      throw error;
    }
    paused = false;
    if (username && username !== cleaned) {
      await disconnect(false);
      hub.resetBoard();
    }
    username = cleaned;
    attempts = 0;
    if (state === 'connected' || state === 'connecting') {
      hub.setStatus(state === 'connected', hub.status.message, username);
      return publicState();
    }
    state = 'idle';
    await startConnect();
    return publicState();
  }

  async function disconnect(announce = true) {
    if (announce) paused = true;
    clearRetry();
    const current = conn;
    conn = null;
    generation += 1;
    state = 'idle';
    if (current) {
      try {
        const result = current.disconnect();
        if (result && typeof result.catch === 'function') await result.catch(() => {});
      } catch { /* ignore */ }
    }
    if (announce) hub.setStatus(false, 'تم قطع الاتصال ببث تيك توك', username);
    return publicState();
  }

  function publicState() {
    return {
      ok: true,
      state,
      username,
      live: state === 'connected',
      paused,
      retrying: !!retryTimer,
      viewers: hub.viewers,
      message: hub.status.message,
      lastEventAgeMs: Date.now() - lastAnyAt
    };
  }

  if (enableWatchdogs) {
    setInterval(() => {
      if (state === 'connected' && Date.now() - lastAnyAt > 90000) {
        drop('لا أحداث منذ ٩٠ ثانية');
      }
    }, 15000).unref?.();

    setInterval(() => {
      if (!paused && (state === 'idle' || state === 'down') && username && !retryTimer) {
        startConnect().catch(() => {});
      }
    }, 20000).unref?.();
  }

  const bootUser = resolveLiveUsername(process.env.TIKTOK_USERNAME || '', DEFAULT_TIKTOK_USERNAME);
  if (autoStart && bootUser && isValidUsername(bootUser)) {
    connect(bootUser).catch(() => {});
  } else if (!username) {
    hub.setStatus(false, `بانتظار بدء بث @${bootUser} على تيك توك`, bootUser);
  }

  return { connect, disconnect, publicState };
}

const globalKey = '__starArenaTikTok';
export function getTikTokSession() {
  if (!globalThis[globalKey]) globalThis[globalKey] = createTikTokSession();
  return globalThis[globalKey];
}
