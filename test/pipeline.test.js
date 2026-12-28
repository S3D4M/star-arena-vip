import test from 'node:test';
import assert from 'node:assert/strict';
import { getHub } from '../lib/hub.js';

const user = {
  id: '42',
  displayId: 'pipeline_star',
  nickname: 'نجم المسار',
  avatarThumb: { urlList: ['https://p16.tiktokcdn.com/p.jpeg'] }
};

test('hub accepts every supported live event type', () => {
  const hub = getHub();
  hub.resetBoard();
  const seen = [];
  const stop = hub.subscribe((event) => seen.push(event.t));

  const payloads = [
    { type: 'member', user },
    { type: 'chat', user, content: 'هلا' },
    { type: 'like', user, count: 3, total: '100' },
    { type: 'gift', user, giftId: '1', repeatCount: 1, repeatEnd: 1, gift: { type: 0, name: 'قلب', diamondCount: 1 } },
    { type: 'follow', user },
    { type: 'share', user },
    { type: 'social', user, followCount: '9', common: { displayText: { key: 'pm_mt_guidance_share' } } },
    { type: 'emote', user, emoteList: [{ emoteId: 'e1' }] },
    { type: 'subNotify', user, subMonth: '1' },
    { type: 'superFan', user },
    { type: 'envelope', envelopeInfo: { sendUserId: '42', sendUserName: 'pipeline_star', diamondCount: 9 } },
    { type: 'questionNew', data: { content: 'سؤال', user } },
    { type: 'roomUser', totalUser: '77' }
  ];

  for (const payload of payloads) {
    const result = hub.ingest(payload);
    assert.ok(result, 'dropped ' + payload.type);
  }

  stop();
  for (const kind of ['join', 'chat', 'like', 'gift', 'follow', 'share', 'emote', 'subscribe', 'envelope', 'question', 'viewers']) {
    assert.ok(seen.includes(kind), 'missing ' + kind);
  }
  assert.equal(hub.viewers, 77);
  const player = hub.snapshot().players.find((item) => item.id === '42');
  assert.ok(player);
  assert.ok(player.points > 0);
});
