import test from 'node:test';
import assert from 'node:assert/strict';
import { createGiftTracker, normalizeEvent, pointsFor } from '../lib/normalize.js';
import { getHub } from '../lib/hub.js';

const userV3 = {
  id: '9988',
  displayId: 'star_fan',
  nickname: 'نجمة',
  avatarThumb: { urlList: ['https://p16-sign.tiktokcdn.com/avatar.jpeg'] }
};

test('v3 chat uses content, displayId, and nested avatar urls', () => {
  const event = normalizeEvent({
    type: 'chat',
    user: userV3,
    content: 'مرحبا الساحة'
  });
  assert.equal(event.t, 'chat');
  assert.equal(event.username, 'star_fan');
  assert.equal(event.id, '9988');
  assert.equal(event.text, 'مرحبا الساحة');
  assert.equal(event.pic, 'https://p16-sign.tiktokcdn.com/avatar.jpeg');
});

test('legacy flattened chat still works', () => {
  const event = normalizeEvent({
    type: 'chat',
    uniqueId: 'legacy_user',
    userId: '55',
    nickname: 'قديم',
    comment: 'hello',
    profilePictureUrl: 'https://p16.tiktokcdn.com/legacy.jpeg'
  });
  assert.equal(event.t, 'chat');
  assert.equal(event.username, 'legacy_user');
  assert.equal(event.text, 'hello');
});

test('likes use likeCount/count and never totalLikeCount/total', () => {
  const modern = normalizeEvent({ type: 'like', user: userV3, count: 7, total: '9000' });
  assert.equal(modern.t, 'like');
  assert.equal(modern.count, 7);

  const legacy = normalizeEvent({ type: 'like', user: userV3, likeCount: 4, totalLikeCount: 12000 });
  assert.equal(legacy.count, 4);
});

test('member maps to join', () => {
  const event = normalizeEvent({ type: 'member', user: userV3, memberCount: 12 });
  assert.equal(event.t, 'join');
  assert.equal(event.id, '9988');
});

test('follow and share dedicated events stay distinct', () => {
  assert.equal(normalizeEvent({ type: 'follow', user: userV3, followCount: '40' }).t, 'follow');
  assert.equal(normalizeEvent({ type: 'share', user: userV3, followCount: '40' }).t, 'share');
});

test('social events use displayType and ignore a present followCount', () => {
  const follow = normalizeEvent({
    type: 'social',
    user: userV3,
    followCount: '88',
    common: { displayText: { key: 'pm_main_follow_message_viewer_2' } }
  });
  const share = normalizeEvent({
    type: 'social',
    user: userV3,
    followCount: '88',
    displayType: 'pm_mt_guidance_share',
    shareCount: 3
  });
  assert.equal(follow.t, 'follow');
  assert.equal(share.t, 'share');
});

test('roomUser reads totalUser and falls back to total', () => {
  assert.deepEqual(normalizeEvent({ type: 'roomUser', totalUser: '321', total: '10' }), { t: 'viewers', n: 321 });
  assert.deepEqual(normalizeEvent({ type: 'roomUser', total: '44' }), { t: 'viewers', n: 44 });
});

test('emote, subscribe, envelope, and question are kept', () => {
  const emote = normalizeEvent({ type: 'emote', user: userV3, emoteList: [{ emoteId: '1' }, { emoteId: '2' }] });
  assert.equal(emote.t, 'emote');
  assert.match(emote.text, /ملصق/);

  const sub = normalizeEvent({ type: 'subNotify', user: userV3, subMonth: '3' });
  assert.equal(sub.t, 'subscribe');

  const fan = normalizeEvent({ type: 'superFanJoin', user: userV3 });
  assert.equal(fan.t, 'subscribe');

  const envelope = normalizeEvent({
    type: 'envelope',
    envelopeInfo: {
      sendUserId: '77',
      sendUserName: 'كنز',
      diamondCount: 20,
      peopleCount: 5,
      sendUserAvatar: { urlList: ['https://p16.tiktokcdn.com/box.jpeg'] }
    }
  });
  assert.equal(envelope.t, 'envelope');
  assert.equal(envelope.diamonds, 20);
  assert.equal(envelope.id, '77');

  const question = normalizeEvent({
    type: 'questionNew',
    data: { content: 'من المتصدر؟', user: userV3 }
  });
  assert.equal(question.t, 'question');
  assert.equal(question.text, 'من المتصدر؟');
});

test('gift fields come from nested v3 gift object', () => {
  const event = normalizeEvent({
    type: 'gift',
    user: userV3,
    giftId: '5655',
    repeatCount: 3,
    repeatEnd: 0,
    groupId: 'g1',
    gift: { name: 'وردة', type: 1, diamondCount: 1 }
  });
  assert.equal(event.t, 'gift');
  assert.equal(event.gift, 'وردة');
  assert.equal(event.giftId, '5655');
  assert.equal(event.diamonds, 1);
  assert.equal(event.giftType, 1);
  assert.equal(event.repeatCount, 3);
});

test('legacy giftDetails.giftType is recognized', () => {
  const event = normalizeEvent({
    type: 'gift',
    user: userV3,
    giftId: 1,
    repeatCount: 2,
    repeatEnd: false,
    giftName: 'Rosa',
    diamondCount: 1,
    giftType: 1,
    giftDetails: { giftType: 1, giftName: 'Rosa', diamondCount: 1 }
  });
  assert.equal(event.giftType, 1);
  assert.equal(event.gift, 'Rosa');
});

test('streak gifts score only the newly added repeats', () => {
  const tracker = createGiftTracker();
  const base = {
    t: 'gift',
    id: '9988',
    giftId: '5655',
    gift: 'وردة',
    diamonds: 1,
    giftType: 1,
    groupId: 'abc'
  };
  const first = tracker.apply({ ...base, repeatCount: 1, count: 1, repeatEnd: 0 });
  const second = tracker.apply({ ...base, repeatCount: 2, count: 2, repeatEnd: 0 });
  const third = tracker.apply({ ...base, repeatCount: 5, count: 5, repeatEnd: 1 });
  assert.equal(first.count, 1);
  assert.equal(second.count, 1);
  assert.equal(third.count, 3);
  assert.equal(first.count + second.count + third.count, 5);
});

test('non-streak gifts count immediately', () => {
  const tracker = createGiftTracker();
  const event = tracker.apply({
    t: 'gift', id: '1', giftId: '9', gift: 'أسد', diamonds: 100, giftType: 2, repeatCount: 1, count: 1, repeatEnd: 0
  });
  assert.equal(event.count, 1);
  assert.equal(event.pending, false);
});

test('TikFinity wrapper {event,data} is accepted', () => {
  const event = normalizeEvent({
    event: 'chat',
    data: { user: userV3, comment: 'من الجسر' }
  });
  assert.equal(event.t, 'chat');
  assert.equal(event.text, 'من الجسر');
});

test('hub admits a chatter who never sent a join and scores a finished streak once', () => {
  const hub = getHub();
  hub.resetBoard();
  hub.ingest({ type: 'chat', user: { id: 'u1', displayId: 'one', nickname: 'واحد' }, content: 'هاي' });
  hub.ingest({
    type: 'gift',
    user: { id: 'u1', displayId: 'one', nickname: 'واحد' },
    giftId: '1',
    repeatCount: 1,
    repeatEnd: 0,
    groupId: 's',
    gift: { type: 1, name: 'وردة', diamondCount: 1 }
  });
  hub.ingest({
    type: 'gift',
    user: { id: 'u1', displayId: 'one', nickname: 'واحد' },
    giftId: '1',
    repeatCount: 4,
    repeatEnd: 1,
    groupId: 's',
    gift: { type: 1, name: 'وردة', diamondCount: 1 }
  });
  const player = hub.snapshot().players.find((p) => p.id === 'u1');
  assert.ok(player);
  // chat 1 + rose streak 4 diamonds
  assert.equal(player.points, 5);
});

test('points for likes use the increment', () => {
  assert.equal(pointsFor({ t: 'like', count: 6 }), 6);
});
