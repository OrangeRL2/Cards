'use strict';
// The calendar claim, Fans, card grants, and bonus Guess attempts are one guarded User-document write.
// PullQuota is a different collection; its credit uses a per-day idempotency key,
// and replays on /xmas until successful. No MongoDB multi-document transaction required.
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const User = require('../models/User');
const PullQuota = require('../models/PullQuota');
const { NUMBERED_PADORUS, PADORU_X } = require('../config/xmas2');
const { getAllBirthdayFiles } = require('./birthdayPool');
const Calendar = require('../config/xmas2Advent');
let settings = {};
try { settings = require('../config.json'); } catch { /* local tests */ }

const DAY_MS = 86400000;
const ART_ROOT = path.resolve(process.env.XMAS2_ADVENT_ASSETS_BASE || path.join(__dirname, '..', 'assets', 'images'));
const IMAGE_BASE = (process.env.IMAGE_BASE || 'http://152.69.195.48/images').replace(/\/$/, '');
function jstDate(now = new Date()) { return new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10); }
function dateDay(date) { return Math.trunc(Date.parse(`${date}T00:00:00Z`) / DAY_MS); }
function dayFor(now = new Date()) { return dateDay(jstDate(now)) - dateDay(Calendar.START_DAY) + 1; }
function calendarDay(now = new Date()) { const day = dayFor(now); return day >= 1 && day <= 20 ? day : null; }
function claimsToday(claims, now = new Date()) {
  const today = jstDate(now);
  return (claims || []).filter(r => {
    const claimed = new Date(r.claimedAt);
    return Number.isFinite(claimed.getTime()) && jstDate(claimed) === today;
  }).length;
}
function availableDays(claims, now = new Date()) {
  const today = calendarDay(now);
  if (!today) return [];
  const claimed = new Set((claims || []).map(r => Number(r.day)));
  return Array.from({ length: today }, (_, i) => i + 1).filter(day => !claimed.has(day));
}
function selectTier(day, random = Math.random) {
  if (day === 13) return 'eve';
  if (day === 14) return 'christmas';
  if (day === 20) return 'newyear';
  const value = random() * 100;
  return value < Calendar.NORMAL_WEIGHTS.common ? 'common' :
    value < Calendar.NORMAL_WEIGHTS.common + Calendar.NORMAL_WEIGHTS.uncommon ? 'uncommon' : 'lucky';
}
function pick(array, random) { return Math.min(array.length - 1, Math.floor(random() * array.length)); }
function rollPadoru(random = Math.random) {
  const cards = [...NUMBERED_PADORUS, PADORU_X];
  const total = cards.reduce((sum, c) => sum + c.ratePercent, 0);
  let roll = random() * total;
  for (const card of cards) {
    roll -= card.ratePercent;
    if (roll < 0) return { name: card.name, rarity: card.rarity, count: 1 };
  }
  const last = cards[cards.length - 1];
  return { name: last.name, rarity: last.rarity, count: 1 };
}
// All percentages are measured against ALL ordinary calendar gifts.
// Tier is selected first (60/30/10), then a reward within that tier.
// P is deliberately excluded from OSR–UR; these are OSR, SY and UR only.
const REWARDS = Object.freeze(Object.fromEntries(
  Object.entries(Calendar.NORMAL_REWARD_WEIGHTS).map(([tier, rewards]) => [
    tier, Object.freeze(Object.entries(rewards).map(([kind, weight]) => Object.freeze({ kind, weight }))),
  ])
));
function rollInt(min, max, random) {
  return Math.min(max, min + Math.floor(random() * (max - min + 1)));
}
function randomCardFromRarity(rarity, random = Math.random) {
  // Birthday pool intentionally includes ALL months, unlike ordinary BDAY pulls.
  const files = rarity === 'BDAY' ? getAllBirthdayFiles() :
    (fs.existsSync(path.join(ART_ROOT, rarity)) ? fs.readdirSync(path.join(ART_ROOT, rarity))
      .filter(f => /\.(png|jpe?g|gif|webp)$/i.test(f)) : [])
      .map(f => path.join(ART_ROOT, rarity, f));
  if (!files.length) throw new Error(`[xmas2-advent] Cannot award ${rarity}: no card images in the local ${rarity} pool.`);
  const file = files[pick(files, random)];
  return { name: path.basename(file, path.extname(file)), rarity, count: 1 };
}
function selectReward(tier, random = Math.random) {
  const options = REWARDS[tier];
  if (!options) return null;
  let roll = random() * options.reduce((total, entry) => total + entry.weight, 0);
  for (const entry of options) {
    roll -= entry.weight;
    if (roll < 0) return entry.kind;
  }
  return options[options.length - 1].kind;
}
function giftFor(day, choice, random = Math.random, cardRarity = 'XMAS2') {
  const tier = selectTier(day, random);
  const receipt = {
    day, claimedAt: new Date(), tier, rewardKind: null,
    fans: 0, eventPulls: 0, guessAttempts: 0, cards: [],
    openerIndex: 0, flavorIndex: 0, secretLineIndex: 0, secretRevealedAt: null,
  };
  if (REWARDS[tier]) {
    const kind = selectReward(tier, random);
    receipt.rewardKind = kind;
    if (kind === 'padoru') {
      const count = tier === 'common' ? rollInt(1, 2, random) : rollInt(3, 5, random);
      for (let i = 0; i < count; i++) receipt.cards.push(rollPadoru(random));
    } else if (kind === 'sr') receipt.cards.push(randomCardFromRarity('SR', random));
    else if (kind === 'fans') receipt.fans = rollInt(100, 500, random);
    else if (kind === 'guess') receipt.guessAttempts = 1;
    else if (kind === 'osr_to_ur') {
      const weights = Calendar.OSR_TO_UR_WEIGHTS;
      let roll = random() * Object.values(weights).reduce((a, b) => a + b, 0);
      let rarity = 'UR';
      for (const [key, weight] of Object.entries(weights)) {
        roll -= weight;
        if (roll < 0) { rarity = key; break; }
      }
      receipt.cards.push(randomCardFromRarity(rarity, random));
    } else if (kind === 'pulls') {
      receipt.eventPulls = tier === 'uncommon' ? rollInt(2, 3, random) : rollInt(5, 10, random);
    } else if (kind === 'bday') receipt.cards.push(randomCardFromRarity('BDAY', random));
    else if (kind === 'our') receipt.cards.push(randomCardFromRarity('OUR', random));
  } else if (tier === 'eve') { receipt.eventPulls = 10; receipt.fans = 1000; }
  else if (tier === 'christmas') {
    if (!Number.isInteger(choice) || choice < 11 || choice > 17) throw new Error('Choose one Padoru numbered 11–17.');
    receipt.eventPulls = 25;
    receipt.cards.push({ name: `Padoru ${choice}`, rarity: 'XMAS2', count: 1 });
  } else if (tier === 'newyear') {
    receipt.eventPulls = 27; receipt.fans = 1000;
    receipt.cards.push({ name: Calendar.SECRET_CARD_NAME, rarity: cardRarity, count: 1 });
    receipt.secretLineIndex = pick(Calendar.SECRET_LINES, random);
  }
  if (REWARDS[tier]) {
    receipt.openerIndex = pick(Calendar.OPENERS, random);
    receipt.flavorIndex = pick(Calendar.FLAVORS, random);
  } else receipt.openerIndex = pick(Calendar.SPECIAL_LINES[tier], random);
  return receipt;
}
function collapse(cards) {
  const byKey = new Map();
  for (const c of cards) {
    const key = `${c.rarity}\u0000${c.name}`;
    if (!byKey.has(key)) byKey.set(key, { ...c });
    else byKey.get(key).count += c.count;
  }
  return [...byKey.values()];
}
function claimPipeline(receipt) {
  const now = receipt.claimedAt;
  const awards = collapse(receipt.cards);
  const existing = { $ifNull: ['$cards', []] };
  const appended = awards.map(card => ({
    _id: new mongoose.Types.ObjectId(), name: card.name, rarity: card.rarity,
    variant: null, count: card.count, locked: false,
    firstAcquiredAt: now, lastAcquiredAt: now,
  }));
  const updateExisting = { $map: { input: existing, as: 'card', in: {
    $let: { vars: { hit: { $filter: { input: awards, as: 'award', cond: { $and: [
      { $eq: ['$$card.name', '$$award.name'] },
      { $eq: ['$$card.rarity', '$$award.rarity'] },
      { $eq: [{ $ifNull: ['$$card.variant', null] }, null] },
    ] } } } }, in: { $cond: [
      { $gt: [{ $size: '$$hit' }, 0] },
      { $mergeObjects: ['$$card', {
        count: { $add: [{ $ifNull: ['$$card.count', 0] }, { $arrayElemAt: [{ $map: { input: '$$hit', as: 'award', in: '$$award.count' } }, 0] }] },
        lastAcquiredAt: now,
      }] },
      '$$card',
    ] } },
  } } };
  const onlyNew = { $filter: { input: appended, as: 'candidate', cond: { $eq: [{ $size: {
    $filter: { input: existing, as: 'card', cond: { $and: [
      { $eq: ['$$card.name', '$$candidate.name'] },
      { $eq: ['$$card.rarity', '$$candidate.rarity'] },
      { $eq: [{ $ifNull: ['$$card.variant', null] }, null] },
    ] } },
  } }, 0] } } };
  return [{ $set: {
    points: { $add: [{ $ifNull: ['$points', 0] }, receipt.fans] },
    holodoriBonusGuesses: { $add: [{ $ifNull: ['$holodoriBonusGuesses', 0] }, receipt.guessAttempts || 0] },
    cards: { $concatArrays: [updateExisting, onlyNew] },
    'xmas2.adventClaims': { $concatArrays: [{ $ifNull: ['$xmas2.adventClaims', []] }, [receipt]] },
  } }];
}
function claimsFor(doc) { return doc?.xmas2?.adventClaims || []; }
async function read(userId) {
  const doc = await User.findOne({ id: String(userId) }).select('xmas2.adventClaims').lean().exec();
  return claimsFor(doc);
}
async function ensureCredits(userId, claims = null) {
  const records = claims || await read(userId);
  const need = records.filter(r => Number(r.eventPulls) > 0);
  if (!need.length) return;
  let quota = await PullQuota.findOne({ userId: String(userId) })
    .select('xmas2AdventCreditedDays').lean().exec();
  if (!quota) {
    // Upsert a missing quota document, but never replace an existing balance.
    try {
      await PullQuota.updateOne({ userId: String(userId) }, { $setOnInsert: {
        userId: String(userId), pulls: 6, lastRefill: new Date(), eventPulls: 0,
      } }, { upsert: true }).exec();
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
    quota = { xmas2AdventCreditedDays: [] };
  }
  const credited = new Set(quota.xmas2AdventCreditedDays || []);
  for (const r of need) {
    if (credited.has(r.day)) continue;
    // The guard and increment happen atomically within one quota document.
    await PullQuota.collection.updateOne(
      { userId: String(userId), xmas2AdventCreditedDays: { $ne: r.day } },
      { $inc: { eventPulls: Number(r.eventPulls) }, $addToSet: { xmas2AdventCreditedDays: r.day } }
    );
  }
}
async function claim(userId, choice = null, { now = new Date(), targetDay = null, random = Math.random, options = settings } = {}) {
  const today = calendarDay(now);
  if (!today || options.xmas2AdventEnabled === false) return { ok: false, message: 'The Christmas Gift Calendar is not open today.' };
  const day = targetDay == null ? today : Number(targetDay);
  if (!Number.isInteger(day) || day < 1 || day > today) {
    return { ok: false, message: 'That Christmas present is not available yet.' };
  }
  const current = await read(userId);
  const prior = current.find(r => r.day === day);
  if (prior) {
    await ensureCredits(userId, current);
    return { ok: true, already: true, receipt: prior };
  }
  if (day === 14 && (!Number.isInteger(choice) || choice < 11 || choice > 17)) {
    return { ok: false, choiceRequired: true, day, message: 'Choose one Padoru from 11 through 17.' };
  }
  const rarity = String(options.xmas2AdventSecretCardRarity || 'XMAS2').trim().toUpperCase();
  const receipt = giftFor(day, choice, random, rarity);
  receipt.claimedAt = now;

  // Atomic, per-present uniqueness prevents duplicate claims even if two requests race.
  // No daily claim limit: a player can catch up on any number of past days.
  const updated = await User.collection.updateOne({
    id: String(userId),
    'xmas2.adventClaims.day': { $ne: day },
  }, claimPipeline(receipt));
  if (!updated.matchedCount) {
    const latest = await read(userId);
    const previous = latest.find(r => r.day === day);
    if (previous) {
      await ensureCredits(userId, latest);
      return { ok: true, already: true, receipt: previous };
    }
    return { ok: false, message: 'Your user inventory was not found. Please run /login first.' };
  }
  // If this fails, the gift remains claimed and recoverable from /xmas.
  // Retrying ensureCredits cannot duplicate the pull credit.
  await ensureCredits(userId, [...current, receipt]);
  return { ok: true, receipt, already: false };
}
async function revealSecret(userId, { now = new Date() } = {}) {
  const result = await User.collection.updateOne(
    { id: String(userId), 'xmas2.adventClaims': { $elemMatch: { day: 20, secretRevealedAt: null } } },
    { $set: { 'xmas2.adventClaims.$.secretRevealedAt': now } }
  );
  const receipt = (await read(userId)).find(r => r.day === 20);
  return { ok: Boolean(receipt), receipt, changed: result.modifiedCount > 0 };
}
function gifUrl(kind, options = settings) {
  const name = Calendar.GIF_FILES[kind];
  if (!name) return null;
  const configured = options[`xmas2Gif${kind[0].toUpperCase()}${kind.slice(1)}`];
  if (typeof configured === 'string' && /^https?:\/\//.test(configured)) return configured;
  if (!fs.existsSync(path.join(ART_ROOT, 'XMAS2', name))) return null;
  return `${IMAGE_BASE}/XMAS2/${encodeURIComponent(name)}`;
}
function cardImageUrl(card) {
  const folder = card.name === Calendar.SECRET_CARD_NAME || card.rarity === '???' ? 'XMAS2' :
    card.rarity === '★★★★★' ? 'HOLODORI/★★★★★' : card.rarity;
  const stem = `${encodeURIComponent(card.name)}`;
  const root = path.join(ART_ROOT, ...folder.split('/'));
  let extension = '.png';
  for (const ext of ['.png', '.jpg', '.jpeg', '.gif', '.webp']) {
    if (fs.existsSync(path.join(root, `${card.name}${ext}`))) { extension = ext; break; }
  }
  return `${IMAGE_BASE}/${folder.split('/').map(encodeURIComponent).join('/')}/${stem}${extension}`;
}
module.exports = { jstDate, dayFor, calendarDay, selectTier, rollPadoru, giftFor,
  claimPipeline, claim, read, ensureCredits, revealSecret, gifUrl, cardImageUrl, claimsFor,
  claimsToday, availableDays, selectReward, randomCardFromRarity, REWARDS };
