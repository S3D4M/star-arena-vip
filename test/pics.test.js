import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractPics, normalizeEvent, prioritizePicUrls } from '../lib/normalize.js';
import {
  cachedPicCount,
  extractProfileAvatarUrls,
  fetchAllowedPic,
  picsFor,
  picVersionFor,
  rememberPics,
  resetPicStore,
  setPicFetch,
  uniqueIdFor
} from '../lib/pics.js';
import { getHub } from '../lib/hub.js';
import { GET as getPic } from '../app/api/pic/[id]/route.js';

const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0xff, 0xd9
]);

function imageResponse(buf = JPEG, type = 'image/jpeg', url = 'https://p16.tiktokcdn.com/a.jpeg') {
  return {
    ok: true,
    status: 200,
    url,
    headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? type : null) },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  };
}

function failResponse(status = 403, url = '') {
  return {
    ok: false,
    status,
    url,
    headers: { get: () => null },
    arrayBuffer: async () => new ArrayBuffer(0),
    text: async () => ''
  };
}

test.afterEach(() => {
  resetPicStore();
  setPicFetch(null);
});

test('extracts every connector 2.x avatar shape and prefers jpeg/webp over heic/avif', () => {
  const user = {
    id: '501',
    displayId: 'real_star',
    nickname: 'نجمة',
    avatarJpg: { urlList: ['https://p16.tiktokcdn.com/from-jpg.jpeg'] },
    profilePicture: {
      url: [
        'https://p16.tiktokcdn.com/thumb.heic',
        'https://p16.tiktokcdn.com/thumb.jpeg'
      ],
      urls: ['https://p19.tiktokcdn.com/thumb.webp']
    },
    avatarMedium: { urlList: ['https://p16.tiktokcdn.com/medium.avif', 'https://p16.tiktokcdn.com/medium.jpeg'] },
    avatarThumb: { urlList: ['https://p16.tiktokcdn.com/small.heic', 'https://p16.tiktokcdn.com/small.png'] },
    avatarLarger: { urlList: ['https://p16.tiktokcdn.com/large.webp'] },
    avatarLarge: { urlList: ['https://p16.tiktokcdn.com/large.jpeg'] },
    profilePictureUrl: 'https://p16.tiktokcdn.com/legacy.jpeg',
    avatarUrl: 'https://p16.tiktokcdn.com/avatar-url.jpeg',
    userDetails: { profilePictureUrls: ['https://p16.tiktokcdn.com/details.jpeg'] }
  };

  const pics = extractPics(user);
  assert.ok(pics.length >= 8);
  assert.equal(pics[0].includes('.heic') || pics[0].includes('.avif'), false);
  assert.ok(pics.some((url) => url.includes('.jpeg') || url.includes('.webp') || url.includes('.png')));
  assert.ok(pics.includes('https://p16.tiktokcdn.com/thumb.heic'));
  assert.ok(pics.includes('https://p16.tiktokcdn.com/medium.avif'));
  assert.ok(pics.indexOf('https://p16.tiktokcdn.com/thumb.jpeg') < pics.indexOf('https://p16.tiktokcdn.com/thumb.heic'));

  const ranked = prioritizePicUrls([
    'https://p16.tiktokcdn.com/a.heic',
    'https://p16.tiktokcdn.com/b.avif',
    'https://p16.tiktokcdn.com/c.webp',
    'https://p16.tiktokcdn.com/d.jpeg'
  ]);
  assert.deepEqual(ranked.slice(0, 2), [
    'https://p16.tiktokcdn.com/c.webp',
    'https://p16.tiktokcdn.com/d.jpeg'
  ]);
});

test('normalizes avatars from chat, like, gift, member, social, emote, envelope, subscribe, and question', () => {
  const heicFirst = {
    id: '77',
    displayId: 'viewer77',
    nickname: 'مشاهد',
    avatarThumb: {
      urlList: [
        'https://p16-sign.tiktokcdn.com/p.heic',
        'https://p16-sign.tiktokcdn.com/p.jpeg'
      ]
    }
  };
  const cases = [
    { type: 'chat', user: heicFirst, content: 'هلا' },
    { type: 'like', user: heicFirst, count: 2 },
    { type: 'gift', user: heicFirst, giftId: '1', repeatCount: 1, repeatEnd: 1, gift: { type: 0, name: 'وردة', diamondCount: 1 } },
    { type: 'member', user: heicFirst },
    { type: 'social', user: heicFirst, common: { displayText: { key: 'pm_main_follow_message_viewer_2' } } },
    { type: 'emote', user: heicFirst, emoteList: [{ emoteId: 'e1' }] },
    { type: 'subNotify', user: heicFirst, subMonth: '1' },
    { type: 'questionNew', data: { content: 'سؤال', user: heicFirst } }
  ];
  for (const payload of cases) {
    const event = normalizeEvent(payload);
    assert.ok(event, payload.type);
    assert.equal(event.pic, 'https://p16-sign.tiktokcdn.com/p.jpeg', payload.type);
    assert.ok(event.pics.includes('https://p16-sign.tiktokcdn.com/p.heic'), payload.type);
  }

  const envelope = normalizeEvent({
    type: 'envelope',
    envelopeInfo: {
      sendUserId: '88',
      sendUserName: 'كنز',
      diamondCount: 9,
      sendUserAvatar: {
        urlList: [
          'https://p16.tiktokcdn.com/box.avif',
          'https://p16.tiktokcdn.com/box.jpeg'
        ]
      }
    }
  });
  assert.equal(envelope.pic, 'https://p16.tiktokcdn.com/box.jpeg');
  assert.ok(envelope.pics.includes('https://p16.tiktokcdn.com/box.avif'));
});

test('rememberPics stores uniqueId, merges fresh urls, and bumps version when avatars refresh', () => {
  const first = rememberPics({ id: '9', username: 'fresh_star' });
  assert.equal(first.uniqueId, 'fresh_star');
  assert.equal(picsFor('9').length, 0);
  const versionBefore = picVersionFor('9');

  const second = rememberPics({
    id: '9',
    username: 'fresh_star',
    pics: ['https://p16.tiktokcdn.com/new.heic', 'https://p16.tiktokcdn.com/new.jpeg']
  });
  assert.equal(second.gainedPics, true);
  assert.ok(picVersionFor('9') > versionBefore);
  assert.equal(picsFor('9')[0], 'https://p16.tiktokcdn.com/new.jpeg');
  assert.equal(uniqueIdFor('9'), 'fresh_star');

  rememberPics({
    id: '9',
    username: 'fresh_star',
    pic: 'https://p16.tiktokcdn.com/newer.jpeg',
    pics: ['https://p16.tiktokcdn.com/newer.jpeg']
  });
  assert.equal(picsFor('9')[0], 'https://p16.tiktokcdn.com/newer.jpeg');
  assert.ok(picsFor('9').includes('https://p16.tiktokcdn.com/new.jpeg'));
});

test('fetchAllowedPic tries every stored url, caches bytes, and serves the proxy route', async () => {
  rememberPics({
    id: '42',
    username: 'cache_star',
    pics: [
      'https://p16.tiktokcdn.com/expired.jpeg',
      'https://p16.tiktokcdn.com/good.jpeg'
    ]
  });

  const hits = [];
  setPicFetch(async (url) => {
    hits.push(String(url));
    if (String(url).includes('expired')) return failResponse(403, url);
    return imageResponse(JPEG, 'image/jpeg', url);
  });

  const first = await fetchAllowedPic('42');
  assert.ok(first);
  assert.equal(first.type, 'image/jpeg');
  assert.equal(first.buf.equals(JPEG), true);
  assert.deepEqual(hits, [
    'https://p16.tiktokcdn.com/expired.jpeg',
    'https://p16.tiktokcdn.com/good.jpeg'
  ]);
  assert.equal(cachedPicCount(), 1);

  const second = await fetchAllowedPic('42');
  assert.equal(second.buf.equals(JPEG), true);
  assert.equal(hits.length, 2);

  const response = await getPic(new Request('http://localhost/api/pic/42'), { params: Promise.resolve({ id: '42' }) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(body.equals(JPEG), true);
});

test('fetchAllowedPic falls back to the next url when the first jpeg candidate fails', async () => {
  rememberPics({
    id: '43',
    username: 'fallback_star',
    pics: [
      'https://p16.tiktokcdn.com/first.jpeg',
      'https://p19.tiktokcdn.com/second.webp'
    ]
  });
  const hits = [];
  setPicFetch(async (url) => {
    hits.push(String(url));
    if (String(url).includes('first.jpeg')) return failResponse(404, url);
    return imageResponse(JPEG, 'image/webp', url);
  });
  const pic = await fetchAllowedPic('43');
  assert.ok(pic);
  assert.equal(pic.type, 'image/jpeg');
  assert.deepEqual(hits, [
    'https://p16.tiktokcdn.com/first.jpeg',
    'https://p19.tiktokcdn.com/second.webp'
  ]);
});

test('fetchAllowedPic looks up @uniqueId when event urls are missing or expired', async () => {
  rememberPics({ id: '55', username: 'profile_star' });
  const html = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': {
        userInfo: {
          user: {
            avatarThumb: 'https://p16.tiktokcdn.com/profile-thumb.jpeg',
            avatarMedium: 'https://p16.tiktokcdn.com/profile-medium.webp',
            avatarLarger: 'https://p16.tiktokcdn.com/profile-large.jpeg'
          }
        }
      }
    }
  })}</script>`;

  const extracted = extractProfileAvatarUrls(html);
  assert.equal(extracted[0], 'https://p16.tiktokcdn.com/profile-thumb.jpeg');

  const hits = [];
  setPicFetch(async (url) => {
    hits.push(String(url));
    if (String(url).includes('tiktok.com/@profile_star')) {
      return {
        ok: true,
        status: 200,
        url,
        headers: { get: () => 'text/html' },
        text: async () => html,
        arrayBuffer: async () => new ArrayBuffer(0)
      };
    }
    if (String(url).includes('profile-thumb.jpeg')) return imageResponse(JPEG, 'image/jpeg', url);
    return failResponse(410, url);
  });

  const pic = await fetchAllowedPic('55');
  assert.ok(pic);
  assert.equal(pic.buf.equals(JPEG), true);
  assert.ok(hits.some((url) => url.includes('/@profile_star')));
  assert.ok(picsFor('55').includes('https://p16.tiktokcdn.com/profile-thumb.jpeg'));
});

test('hub refreshes a player avatar when a later event provides fresh urls', () => {
  const hub = getHub();
  hub.resetBoard();
  resetPicStore();
  hub.ingest({ type: 'member', user: { id: 'u-pic', displayId: 'late_pic', nickname: 'متأخر' } });
  let player = hub.snapshot().players.find((item) => item.id === 'u-pic');
  assert.ok(player);
  assert.equal(player.pic, '');

  const refreshed = hub.ingest({
    type: 'chat',
    user: {
      id: 'u-pic',
      displayId: 'late_pic',
      nickname: 'متأخر',
      avatarThumb: { urlList: ['https://p16.tiktokcdn.com/late.heic', 'https://p16.tiktokcdn.com/late.jpeg'] }
    },
    content: 'صورتي وصلت'
  });
  player = hub.snapshot().players.find((item) => item.id === 'u-pic');
  assert.equal(refreshed.pic, 'https://p16.tiktokcdn.com/late.jpeg');
  assert.equal(player.pic, 'https://p16.tiktokcdn.com/late.jpeg');
  assert.ok(player.picVer >= 1);
});

test('client avatar loader retries the proxy and keeps no-referrer remote fallbacks', () => {
  const game = readFileSync(new URL('../public/game.js', import.meta.url), 'utf8');
  assert.match(game, /referrerPolicy = 'no-referrer'/);
  assert.match(game, /\/api\/pic\//);
  assert.match(game, /retry=1/);
  assert.match(game, /picVer/);
  assert.match(game, /tickerAvatar/);
  assert.match(game, /dataset\.picKey/);
});
