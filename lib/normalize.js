/**
 * Normalize TikTok LIVE payloads from tiktok-live-connector v2 (proto v3),
 * the legacy flattened connector, TikFinity-style bridges, and the game's
 * own event format into one stable shape the arena understands.
 */

const GAME_TYPES = new Set([
  'join', 'chat', 'like', 'gift', 'follow', 'share',
  'subscribe', 'emote', 'envelope', 'question', 'viewers', 'status'
]);

export function cleanUsername(value) {
  return String(value || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/^https?:\/\/(www\.)?tiktok\.com\/@/i, '')
    .replace(/\/live.*$/i, '')
    .replace(/[/?#].*$/, '')
    .slice(0, 64);
}

export function isValidUsername(value) {
  const name = cleanUsername(value);
  return /^[A-Za-z0-9._]{2,64}$/.test(name);
}

function asNumber(value, fallback = 0) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'object' && typeof value.toNumber === 'function') {
    try { return value.toNumber(); } catch { /* ignore */ }
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function truthyEnd(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function collectUrls(out, value) {
  if (!value) return;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value)) out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectUrls(out, item);
    return;
  }
  if (typeof value === 'object') {
    if (Array.isArray(value.urlList)) collectUrls(out, value.urlList);
    if (Array.isArray(value.url_list)) collectUrls(out, value.url_list);
    if (Array.isArray(value.url)) collectUrls(out, value.url);
    if (Array.isArray(value.urls)) collectUrls(out, value.urls);
    if (typeof value.url === 'string') collectUrls(out, value.url);
    if (typeof value.uri === 'string' && /^https?:\/\//i.test(value.uri)) out.push(value.uri);
  }
}

function picFormatRank(url) {
  const value = String(url || '').toLowerCase();
  const path = value.split('?')[0];
  if (/\.(heic|heif|avif)(?:$|[?#])/.test(path) || value.includes('.heic') || value.includes('.avif') || value.includes('format=heic') || value.includes('format=avif')) {
    return 2;
  }
  if (
    /\.(jpe?g|png|webp)(?:$|[?#])/.test(path) ||
    value.includes('.jpeg') ||
    value.includes('.jpg') ||
    value.includes('.png') ||
    value.includes('.webp') ||
    value.includes('format=jpeg') ||
    value.includes('format=jpg') ||
    value.includes('format=png') ||
    value.includes('format=webp')
  ) {
    return 0;
  }
  return 1;
}

export function prioritizePicUrls(urls) {
  const unique = [];
  for (const url of urls || []) {
    if (typeof url === 'string' && /^https?:\/\//i.test(url) && !unique.includes(url)) unique.push(url);
  }
  return unique
    .map((url, index) => ({ url, index, rank: picFormatRank(url) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((item) => item.url)
    .slice(0, 24);
}

export function extractPics(user) {
  if (!user || typeof user !== 'object') return [];
  const out = [];
  // Prefer explicit JPEG sources, then every known TikTok / connector shape.
  collectUrls(out, user.avatarJpg || user.avatar_jpg);
  collectUrls(out, user.profilePicture?.url);
  collectUrls(out, user.profilePicture?.urls);
  collectUrls(out, user.profilePicture);
  collectUrls(out, user.avatarMedium || user.avatar_medium);
  collectUrls(out, user.avatarThumb || user.avatar_thumb);
  collectUrls(out, user.avatarLarger || user.avatar_larger);
  collectUrls(out, user.avatarLarge || user.avatar_large);
  collectUrls(out, user.profilePictureMedium);
  collectUrls(out, user.profilePictureLarge);
  collectUrls(out, user.profilePictureUrl || user.profile_picture_url);
  collectUrls(out, user.avatarUrl || user.avatar_url);
  collectUrls(out, user.avatar);
  if (user.userDetails) {
    collectUrls(out, user.userDetails.profilePictureUrls);
    collectUrls(out, user.userDetails.profilePictureUrl);
  }
  collectUrls(out, user.profilePictureUrls);
  collectUrls(out, user.pic);
  collectUrls(out, user.picture);
  collectUrls(out, user.pics);
  return prioritizePicUrls(out);
}

function deepPics(raw) {
  if (!raw || typeof raw !== 'object') return [];
  const out = [];
  collectUrls(out, extractPics(raw));
  for (const key of ['user', 'sender', 'fromUser', 'author', 'member', 'data', 'userInfo', 'owner']) {
    if (!raw[key]) continue;
    collectUrls(out, extractPics(raw[key]));
    if (raw[key].user) collectUrls(out, extractPics(raw[key].user));
    if (raw[key].data) collectUrls(out, extractPics(raw[key].data));
  }
  const envelope = raw.envelopeInfo || raw.data?.envelopeInfo;
  if (envelope) collectUrls(out, envelope.sendUserAvatar);
  return prioritizePicUrls(out);
}

function userOf(raw) {
  return raw?.user || raw?.data?.user || raw?.data?.data?.user || raw?.sender || {};
}

function usernameOf(user, raw) {
  return cleanUsername(
    user.displayId || user.uniqueId || user.username || user.userName ||
    user.unique_id || raw.username || raw.uniqueId || raw.displayId || ''
  );
}

function idOf(user, raw, username, name) {
  const id = user.id || user.userId || user.idStr || user.secUid ||
    raw.userId || raw.id || raw.sendUserId || username || name || 'viewer';
  return String(id);
}

function displayName(user, raw, username) {
  return String(user.nickname || user.nickName || user.name || raw.name || raw.nickname || username || 'مشاهد').slice(0, 60);
}

function socialKind(raw) {
  const key = String(
    raw.common?.displayText?.key ||
    raw.displayType ||
    raw.display_type ||
    raw.data?.displayType ||
    ''
  ).toLowerCase();
  const action = String(raw.action || raw.shareType || raw.shareTarget || '').toLowerCase();
  if (key.includes('follow') || action.includes('follow') || Number(raw.followType) > 0) return 'follow';
  if (key.includes('share') || action.includes('share') || raw.shareCount != null) return 'share';
  if (action.includes('follow')) return 'follow';
  return 'share';
}

function giftMeta(raw) {
  const gift = raw.gift && typeof raw.gift === 'object' ? raw.gift : {};
  const details = raw.giftDetails && typeof raw.giftDetails === 'object' ? raw.giftDetails : {};
  const extended = raw.extendedGiftInfo && typeof raw.extendedGiftInfo === 'object' ? raw.extendedGiftInfo : {};
  const giftId = raw.giftId ?? gift.id ?? details.id ?? extended.id ?? '';
  const name = raw.giftName || gift.name || gift.giftName || details.giftName || details.name || extended.name || raw.gift || 'هدية';
  const diamonds = asNumber(
    raw.diamondCount ?? gift.diamondCount ?? details.diamondCount ?? extended.diamond_count ?? extended.diamondCount ?? raw.diamonds,
    0
  );
  const giftType = asNumber(
    raw.giftType ?? gift.type ?? gift.giftType ?? details.giftType ?? details.type ?? extended.giftType ?? extended.type,
    0
  );
  const repeatCount = Math.max(1, asNumber(raw.repeatCount ?? raw.comboCount ?? raw.groupCount ?? raw.count, 1));
  const repeatEnd = raw.repeatEnd;
  const groupId = raw.groupId != null ? String(raw.groupId) : '';
  return { giftId: String(giftId), name: String(name).slice(0, 45), diamonds, giftType, repeatCount, repeatEnd, groupId };
}

function likeCountOf(raw) {
  // Per-update increment only. Never use the room/user running total.
  const increment = raw.likeCount ?? raw.count ?? raw.data?.likeCount ?? raw.data?.count;
  const n = asNumber(increment, 1);
  return Math.max(1, n);
}

function viewerCountOf(raw) {
  const candidates = [
    raw.n, raw.totalUser, raw.total_user, raw.viewerCount, raw.viewer_count,
    raw.total, raw.popularity, raw.data?.totalUser, raw.data?.viewerCount, raw.data?.total
  ];
  for (const value of candidates) {
    const n = parseInt(value, 10);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

function emoteText(raw) {
  const list = raw.emoteList || raw.emotes || raw.data?.emoteList || [];
  if (Array.isArray(list) && list.length) {
    return 'أرسل ملصق' + (list.length > 1 ? ' ×' + list.length : '');
  }
  return raw.comment || raw.content || raw.text || 'أرسل ملصق';
}

function basePerson(raw) {
  const user = userOf(raw);
  const username = usernameOf(user, raw);
  const name = displayName(user, raw, username);
  const id = idOf(user, raw, username, name);
  const pics = prioritizePicUrls([
    ...(Array.isArray(raw.pics) ? raw.pics : []),
    raw.pic,
    ...deepPics(raw)
  ]);
  return {
    id,
    username,
    name,
    pic: pics[0] || '',
    pics
  };
}

/**
 * @returns {object|null} normalized event, or null if it should be ignored
 */
export function normalizeEvent(input) {
  if (!input || typeof input !== 'object') return null;

  // TikFinity / generic bridge wrapper: { event, data }
  let raw = input;
  if (!raw.t && !raw.type && raw.event && raw.data && typeof raw.data === 'object') {
    raw = { type: raw.event, ...raw.data, data: raw.data };
  } else if (!raw.type && raw.event) {
    raw = { ...raw, type: raw.event };
  }

  if (raw.t === 'status' || raw.type === 'status') {
    return {
      t: 'status',
      live: raw.live === true,
      message: String(raw.message || ''),
      username: cleanUsername(raw.username || '')
    };
  }

  const typeHint = String(raw.t || raw.type || raw.event || '').toLowerCase();

  if (raw.t === 'viewers' || typeHint === 'roomuser' || typeHint === 'room_user' || typeHint === 'viewers') {
    const n = viewerCountOf(raw);
    return n == null ? null : { t: 'viewers', n };
  }
  if ((raw.totalUser !== undefined || raw.total_user !== undefined) && !raw.user && !GAME_TYPES.has(raw.t)) {
    const n = viewerCountOf(raw);
    if (n != null) return { t: 'viewers', n };
  }

  // Already in game format
  if (raw.t && GAME_TYPES.has(raw.t) && raw.t !== 'viewers' && raw.t !== 'status') {
    const person = basePerson(raw);
    const event = {
      t: raw.t,
      ...person,
      text: String(raw.text || raw.comment || raw.content || '').slice(0, 240),
      gift: String(raw.gift || raw.giftName || '').slice(0, 45),
      giftId: raw.giftId != null ? String(raw.giftId) : '',
      count: Math.max(1, asNumber(raw.count, 1)),
      diamonds: Math.max(0, asNumber(raw.diamonds ?? raw.diamondCount, 0)),
      giftType: asNumber(raw.giftType, 0),
      repeatEnd: raw.repeatEnd,
      repeatCount: raw.repeatCount != null ? asNumber(raw.repeatCount, 1) : undefined,
      groupId: raw.groupId != null ? String(raw.groupId) : '',
      totalPoints: raw.totalPoints != null ? asNumber(raw.totalPoints, 0) : undefined,
      simulated: raw.simulated === true
    };
    if (raw.t === 'like') event.count = likeCountOf(raw);
    if (raw.t === 'gift') {
      const meta = giftMeta(raw);
      event.gift = meta.name || event.gift || 'هدية';
      event.giftId = meta.giftId || event.giftId;
      event.diamonds = meta.diamonds || event.diamonds;
      event.giftType = meta.giftType || event.giftType;
      event.repeatCount = meta.repeatCount;
      event.repeatEnd = meta.repeatEnd;
      event.groupId = meta.groupId;
      event.count = meta.repeatCount;
    }
    return event;
  }

  const type = typeHint;
  let t = null;
  if (['member', 'join', 'unauthorizedmember'].includes(type)) t = 'join';
  else if (['chat', 'comment'].includes(type)) t = 'chat';
  else if (type === 'emote') t = 'emote';
  else if (type === 'like') t = 'like';
  else if (type === 'gift') t = 'gift';
  else if (type === 'follow') t = 'follow';
  else if (type === 'share') t = 'share';
  else if (type === 'social' || type === 'socialmessage') t = socialKind(raw);
  else if (['subnotify', 'subscribe', 'subscription', 'superfan', 'superfanjoin'].includes(type)) t = 'subscribe';
  else if (type === 'superfanbox' || type === 'envelope') t = 'envelope';
  else if (type === 'questionnew' || type === 'question') t = 'question';
  else if (type === 'roomuser') t = 'viewers';

  if (t === 'viewers') {
    const n = viewerCountOf(raw);
    return n == null ? null : { t: 'viewers', n };
  }
  if (!t) return null;

  if (t === 'envelope') {
    const info = raw.envelopeInfo || raw.data?.envelopeInfo || {};
    const pics = prioritizePicUrls([
      ...(Array.isArray(raw.pics) ? raw.pics : []),
      raw.pic,
      ...deepPics(raw)
    ]);
    const username = cleanUsername(info.sendUserName || raw.username || raw.uniqueId || '');
    const id = String(info.sendUserId || raw.userId || username || 'envelope');
    return {
      t: 'envelope',
      id,
      username,
      name: String(info.sendUserName || raw.name || username || 'مشاهد').slice(0, 60),
      pic: pics[0] || '',
      pics,
      text: 'أرسل صندوق كنز',
      gift: 'صندوق كنز',
      count: 1,
      diamonds: Math.max(0, asNumber(info.diamondCount ?? raw.diamondCount, 0)),
      people: asNumber(info.peopleCount, 0)
    };
  }

  if (t === 'question') {
    const q = raw.data && raw.data.content ? raw.data : raw;
    const wrapped = { ...raw, user: q.user || raw.user };
    const person = basePerson(wrapped);
    return {
      t: 'question',
      ...person,
      text: String(q.content || raw.content || raw.text || '').slice(0, 240),
      count: 1,
      diamonds: 0
    };
  }

  if (t === 'subscribe') {
    const person = basePerson(raw);
    const months = asNumber(raw.subMonth ?? raw.months, 0);
    const label = type.includes('superfan') ? 'سوبر فان' : 'اشتراك';
    return {
      t: 'subscribe',
      ...person,
      text: months > 0 ? `${label} · ${months} شهر` : label,
      count: 1,
      diamonds: 0,
      months
    };
  }

  const person = basePerson(raw);
  const event = {
    t,
    ...person,
    text: '',
    gift: '',
    giftId: '',
    count: 1,
    diamonds: 0
  };

  if (t === 'chat') {
    event.text = String(raw.content || raw.comment || raw.text || raw.message || raw.data?.content || raw.data?.comment || '').slice(0, 240);
  } else if (t === 'emote') {
    event.text = String(emoteText(raw)).slice(0, 240);
  } else if (t === 'like') {
    event.count = likeCountOf(raw);
    event.totalLikes = asNumber(raw.totalLikeCount ?? raw.total ?? raw.data?.totalLikeCount ?? raw.data?.total, 0);
  } else if (t === 'gift') {
    const meta = giftMeta(raw);
    event.gift = meta.name;
    event.giftId = meta.giftId;
    event.diamonds = meta.diamonds;
    event.giftType = meta.giftType;
    event.repeatCount = meta.repeatCount;
    event.repeatEnd = meta.repeatEnd;
    event.groupId = meta.groupId;
    event.count = meta.repeatCount;
  }

  return event;
}

export function pointsFor(event) {
  switch (event.t) {
    case 'join':
    case 'viewers':
    case 'status':
      return 0;
    case 'chat':
    case 'emote':
    case 'question':
      return 1;
    case 'like':
      return Math.max(1, asNumber(event.count, 1));
    case 'gift':
      return Math.max(1, Math.max(0, asNumber(event.diamonds, 0)) * Math.max(1, asNumber(event.count, 1)));
    case 'follow':
      return 2;
    case 'share':
      return 3;
    case 'subscribe':
      return 8;
    case 'envelope':
      return Math.max(5, asNumber(event.diamonds, 0) || 5);
    default:
      return 1;
  }
}

/**
 * Gift streak accounting.
 * Streakable gifts (`giftType === 1` / `gift.type === 1`) send cumulative
 * `repeatCount` updates. Score only the newly added repeats, and treat
 * `repeatEnd` as the close of that streak.
 */
export function createGiftTracker() {
  const streaks = new Map();

  function keyOf(event) {
    return [event.id, event.giftId || event.gift || '', event.groupId || ''].join(':');
  }

  return {
    apply(event) {
      if (!event || event.t !== 'gift') return event;
      const streakable = Number(event.giftType) === 1;
      const repeatCount = Math.max(1, asNumber(event.repeatCount ?? event.count, 1));
      const ended = truthyEnd(event.repeatEnd);
      if (!streakable) {
        return { ...event, count: repeatCount, streak: false, pending: false };
      }
      const key = keyOf(event);
      const prev = streaks.get(key) || 0;
      const delta = Math.max(0, repeatCount - prev);
      if (ended) streaks.delete(key);
      else streaks.set(key, repeatCount);
      if (delta <= 0 && !ended) return null;
      return {
        ...event,
        count: Math.max(delta, ended && delta === 0 ? 0 : delta),
        repeatCount,
        streak: true,
        pending: !ended
      };
    },
    reset() { streaks.clear(); }
  };
}

export { GAME_TYPES };
