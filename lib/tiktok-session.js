import { cleanUsername, isValidUsername } from './normalize.js';
import { getHub } from './hub.js';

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

function createSession() {
  const hub = getHub();
  let conn = null;
  let state = 'idle';
  let attempts = 0;
  let retryTimer = null;
  let generation = 0;
  let lastAnyAt = Date.now();
  let username = '';
  let ConnClass = null;
  let loadError = '';

  async function loadConnector() {
    if (ConnClass) return ConnClass;
    try {
      const lib = await import('tiktok-live-connector');
      ConnClass = lib.TikTokLiveConnection;
      if (!ConnClass) throw new Error('TikTokLiveConnection غير موجود في المكتبة');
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

  function backoff() {
    attempts += 1;
    if (attempts <= 2) return 2500;
    if (attempts <= 5) return 6000;
    return 12000;
  }

  function schedule(ms) {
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
    const wait = backoff();
    hub.setStatus(false, `${reason} — إعادة المحاولة خلال ${Math.round(wait / 1000)} ث`, username);
    schedule(wait);
  }

  async function startConnect() {
    if (!username) return;
    if (state === 'connecting' || state === 'connected') return;
    clearRetry();
    state = 'connecting';
    const myGen = ++generation;
    hub.setStatus(false, `جارٍ الاتصال ببث @${username}…`, username);

    let Connection;
    try {
      Connection = await loadConnector();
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
      hub.setStatus(false, 'خطأ اتصال: ' + errText(error), username);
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
      const wait = backoff();
      const offline = /offline|not live|UserOffline|isn't online|is not online|not online/i.test(errText(error));
      hub.setStatus(
        false,
        offline
          ? `بانتظار بدء بث @${username} على تيك توك`
          : `تعذّر الاتصال (@${username}): ${errText(error)}`,
        username
      );
      schedule(wait);
    }
  }

  async function connect(nextUsername) {
    const cleaned = cleanUsername(nextUsername);
    if (!isValidUsername(cleaned)) {
      const error = new Error('اسم المستخدم غير صالح');
      error.status = 400;
      throw error;
    }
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
      viewers: hub.viewers,
      message: hub.status.message,
      lastEventAgeMs: Date.now() - lastAnyAt
    };
  }

  setInterval(() => {
    if (state === 'connected' && Date.now() - lastAnyAt > 90000) {
      drop('لا أحداث منذ ٩٠ ثانية');
    }
  }, 15000).unref?.();

  setInterval(() => {
    if ((state === 'idle' || state === 'down') && username && !retryTimer) {
      startConnect().catch(() => {});
    }
  }, 20000).unref?.();

  const bootUser = cleanUsername(process.env.TIKTOK_USERNAME || '');
  if (bootUser && isValidUsername(bootUser)) {
    connect(bootUser).catch(() => {});
  } else {
    hub.setStatus(false, 'أدخل اسم حساب تيك توك ثم اضغط اتصال', '');
  }

  return { connect, disconnect, publicState };
}

const globalKey = '__starArenaTikTok';
export function getTikTokSession() {
  if (!globalThis[globalKey]) globalThis[globalKey] = createSession();
  return globalThis[globalKey];
}
