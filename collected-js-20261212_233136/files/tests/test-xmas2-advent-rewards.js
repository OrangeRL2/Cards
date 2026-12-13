'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xmas2-reward-test-'));
process.env.XMAS2_ADVENT_ASSETS_BASE = tmp;
process.env.BDAY_FULL_FOLDER = path.join(tmp, 'BDAY');
for (const rarity of ['SR', 'OSR', 'SY', 'UR', 'BDAY', 'OUR']) {
  const folder = path.join(tmp, rarity);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${rarity} Test 001.png`), 'fixture');
}
// The live bot depends on discord.js/mongoose. This test uses fake models to
// test reward logic without connecting to the production database.
const doc = { id: 'test', points: 0, holodoriBonusGuesses: 0, cards: [], xmas2: { adventClaims: [] } };
const quota = { userId: 'test', eventPulls: 0, xmas2AdventCreditedDays: [] };
const data = { writes: 0 };
function chain(value) { return { select() { return this; }, lean() { return this; }, exec: async () => value }; }
const FakeUser = {
  findOne: () => chain(doc),
  collection: {
    updateOne: async (filter, pipeline) => {
      const day = filter['xmas2.adventClaims.day']?.$ne;
      if (doc.xmas2.adventClaims.some(x => x.day === day)) return { matchedCount: 0, modifiedCount: 0 };
      const receipt = pipeline[0].$set['xmas2.adventClaims'].$concatArrays[1][0];
      doc.xmas2.adventClaims.push(receipt);
      doc.points += receipt.fans;
      doc.holodoriBonusGuesses += receipt.guessAttempts || 0;
      data.writes++;
      return { matchedCount: 1, modifiedCount: 1 };
    },
  },
};
const FakeQuota = {
  findOne: () => chain(quota),
  updateOne: () => chain(quota),
  collection: {
    updateOne: async (filter, update) => {
      const day = filter.xmas2AdventCreditedDays.$ne;
      if (quota.xmas2AdventCreditedDays.includes(day)) return { matchedCount: 0 };
      quota.xmas2AdventCreditedDays.push(day);
      quota.eventPulls += update.$inc.eventPulls;
      return { matchedCount: 1 };
    },
  },
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'mongoose') return { Types: { ObjectId: class ObjectId {} } };
  if (parent?.filename?.endsWith('/utils/xmas2Advent.js') && request === '../models/User') return FakeUser;
  if (parent?.filename?.endsWith('/utils/xmas2Advent.js') && request === '../models/PullQuota') return FakeQuota;
  return originalLoad.apply(this, arguments);
};
const Advent = require('../utils/xmas2Advent');
const Calendar = require('../config/xmas2Advent');
Module._load = originalLoad;
const seq = (...numbers) => {
  let i = 0;
  return () => (i < numbers.length ? numbers[i++] : 0.1);
};
function expect(receipt, tier, kind) {
  assert.equal(receipt.tier, tier);
  assert.equal(receipt.rewardKind, kind);
}
(async () => {
  const weights = Calendar.NORMAL_REWARD_WEIGHTS;
  assert.equal(Object.values(Calendar.NORMAL_WEIGHTS).reduce((a,b)=>a+b,0), 100);
  for (const [tier, entries] of Object.entries(weights)) {
    assert.equal(Object.values(entries).reduce((a,b)=>a+b,0), Calendar.NORMAL_WEIGHTS[tier]);
  }
  let r = Advent.giftFor(1, null, seq(0.1, 0.02, 0.1, 0.1));
  expect(r, 'common', 'padoru'); assert.equal(r.cards.length, 1);
  r = Advent.giftFor(1, null, seq(0.1, 0.02, 0.99, 0.1, 0.1));
  assert.equal(r.cards.length, 2);
  r = Advent.giftFor(1, null, seq(0.1, 0.5, 0.1, 0.1));
  expect(r, 'common', 'sr'); assert.equal(r.cards[0].rarity, 'SR');
  r = Advent.giftFor(1, null, seq(0.1, 0.99, 0.0, 0.1, 0.1));
  expect(r, 'common', 'fans'); assert.equal(r.fans, 100);
  r = Advent.giftFor(1, null, seq(0.1, 0.99, 0.999, 0.1, 0.1));
  assert.equal(r.fans, 500);
  r = Advent.giftFor(1, null, seq(0.65, 0.1, 0.0, 0.1, 0.1, 0.1));
  expect(r, 'uncommon', 'padoru'); assert.equal(r.cards.length, 3);
  r = Advent.giftFor(1, null, seq(0.65, 0.1, 0.999, 0.1, 0.1, 0.1, 0.1, 0.1));
  assert.equal(r.cards.length, 5);
  r = Advent.giftFor(1, null, seq(0.65, 0.4, 0.1, 0.1));
  expect(r, 'uncommon', 'guess'); assert.equal(r.guessAttempts, 1);
  for (const [rarity, rarityRoll] of [['OSR', 0.1], ['SY', 0.8], ['UR', 0.99]]) {
    r = Advent.giftFor(1, null, seq(0.65, 0.7, rarityRoll, 0.1, 0.1, 0.1));
    expect(r, 'uncommon', 'osr_to_ur'); assert.equal(r.cards[0].rarity, rarity);
  }
  r = Advent.giftFor(1, null, seq(0.65, 0.9, 0.999, 0.1, 0.1));
  expect(r, 'uncommon', 'pulls'); assert.equal(r.eventPulls, 3);
  r = Advent.giftFor(1, null, seq(0.95, 0.1, 0.99, 0.1, 0.1));
  expect(r, 'lucky', 'pulls'); assert.equal(r.eventPulls, 10);
  r = Advent.giftFor(1, null, seq(0.95, 0.8, 0.1, 0.1, 0.1));
  expect(r, 'lucky', 'bday'); assert.equal(r.cards[0].rarity, 'BDAY');
  r = Advent.giftFor(1, null, seq(0.95, 0.99, 0.1, 0.1, 0.1));
  expect(r, 'lucky', 'our'); assert.equal(r.cards[0].rarity, 'OUR');
  r = Advent.giftFor(13, null, seq(0.1)); assert.equal(r.eventPulls, 10); assert.equal(r.fans, 1000);
  r = Advent.giftFor(14, 17, seq(0.1)); assert.equal(r.cards[0].name, 'Padoru 17'); assert.equal(r.eventPulls, 25);
  r = Advent.giftFor(20, null, seq(0.1)); assert.equal(r.eventPulls, 27); assert.equal(r.fans, 1000); assert.equal(r.cards[0].name, 'New Years Card 2027');
  assert.deepEqual(Advent.availableDays([], new Date('2026-12-20T12:00:00+09:00')), [1,2,3,4,5,6,7,8,9]);
  const now = new Date('2026-12-20T12:00:00+09:00');
  // Nine consecutive claims on the same JST day must all be accepted.
  for (let d = 1; d <= 9; d++) {
    const result = await Advent.claim('test', null, { now, targetDay: d, random: seq(0.65, 0.4, 0.1, 0.1), options: { xmas2AdventEnabled: true } });
    assert.equal(result.ok, true);
    assert.equal(result.already, false);
  }
  assert.equal(doc.xmas2.adventClaims.length, 9);
  assert.equal(doc.holodoriBonusGuesses, 9);
  const repeated = await Advent.claim('test', null, { now, targetDay: 3, options: { xmas2AdventEnabled: true } });
  assert.equal(repeated.ok, true); assert.equal(repeated.already, true); assert.equal(doc.holodoriBonusGuesses, 9);
  const raceNow = new Date('2026-12-21T12:00:00+09:00');
  const responses = await Promise.all([1,2,3,4].map(() => Advent.claim('test', null, { now: raceNow, targetDay: 10, random: seq(0.1, 0.99, 0.5, 0.1, 0.1), options: {xmas2AdventEnabled: true} })));
  assert(responses.every(r=>r.ok));
  assert.equal(doc.xmas2.adventClaims.length, 10);
  assert.equal(data.writes, 10);
  assert.equal(doc.points, 300);
  const p = Advent.claimPipeline(Advent.giftFor(1, null, seq(0.65, 0.4)));
  assert(p[0].$set.holodoriBonusGuesses);
  assert(!JSON.stringify(p).includes('MAX_DAILY_CLAIMS'));
  console.log('PASS: gift tiers, exact rewards, 17-day calendar, nine same-day catchups, duplicate claims, parallel claims, gift pipeline');
})().finally(() => fs.rmSync(tmp, { recursive: true, force: true })).catch(err => { console.error(err); process.exitCode=1; });
