'use strict';

// Extra Christmas gifts: independently claimable after the corresponding
// Advent present. The receipt and inventory are committed in ONE user update.
const mongoose = require('mongoose');
const User = require('../models/User');
const Advent = require('./xmas2Advent');
const { CHRISTMAS_PRESENTS } = require('../config/xmas2Advent');
const { pickHolodoriLoginReward, pickExactHolodoriFiveStar } = require('./holodoriLoginReward');
let settings = {};
try { settings = require('../config.json'); } catch { /* optional local config */ }

const EVE_CARDS = Object.freeze([
  'Lamy 101', 'AZKi 101', 'Koyori 102',
  'Noel 101', 'Pekora 101', 'Marine 101', 'Flare 101', 'Bijou 101',
]);
const PULLS = Object.freeze({
  eve: Object.freeze({ day: 13, label: 'Christmas Pull', total: 8 }),
  christmas: Object.freeze({ day: 14, label: 'Christmas Holodori 10-Pull', total: 10 }),
});
function definition(kind) {
  return Object.prototype.hasOwnProperty.call(PULLS, kind) ? PULLS[kind] : null;
}
function receiptFor(records, kind) {
  return (records || []).find(r => r.kind === kind) || null;
}
function available(kind, adventClaims, records, now = new Date(), options = settings) {
  const def = definition(kind);
  const today = Advent.calendarDay(now);
  return Boolean(def && today && today >= def.day && options.xmas2AdventEnabled !== false &&
    (adventClaims || []).some(r => Number(r.day) === def.day) && !receiptFor(records, kind));
}

function presentFor(colour) {
  return Object.prototype.hasOwnProperty.call(CHRISTMAS_PRESENTS, colour)
    ? CHRISTMAS_PRESENTS[colour] : null;
}
function buildCards(kind, userId, rng = Math.random, { colour } = {}) {
  if (kind === 'eve') return EVE_CARDS.map(name => ({ name, rarity: 'SR', count: 1 }));
  if (kind !== 'christmas') throw new Error('Invalid Christmas pull.');
  // One explicit, event-only 5-star gift for every recipient. The other nine
  // use the existing account-specific daily rates; no ordinary rates change.
  const present = presentFor(colour);
  if (!present) throw new Error('Select Blue or Pink before opening the Christmas Day present.');
  const guaranteed = pickExactHolodoriFiveStar(present.guaranteedCard);
  // Iofifteen is commonly stored as Iofi in the existing artwork directory.
  const allowedMembers = present.members.flatMap(member => member === 'Iofifteen' ? [member, 'Iofi'] : [member]);
  const cards = [guaranteed];
  while (cards.length < 10) cards.push(pickHolodoriLoginReward(userId, rng, { allowedMembers }));
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards.map(({ name, rarity }) => ({ name, rarity, count: 1 }));
}

function collapse(cards) {
  const map = new Map();
  for (const card of cards) {
    const key = JSON.stringify([card.rarity, card.name]);
    const entry = map.get(key);
    if (entry) entry.count += card.count;
    else map.set(key, { ...card });
  }
  return [...map.values()];
}

// Store the same per-copy ownership count shown by ordinary /pull. Compute
// against the pre-update inventory in the atomic pipeline, not a later read.
function receiptExpression(receipt) {
  const seen = new Map();
  const cards = receipt.cards.map(card => {
    const key = JSON.stringify([card.rarity, card.name]);
    const occurrence = (seen.get(key) || 0) + card.count;
    seen.set(key, occurrence);
    const matching = { $filter: {
      input: { $ifNull: ['$cards', []] }, as: 'owned',
      cond: { $and: [
        { $eq: ['$$owned.name', { $literal: card.name }] },
        { $eq: ['$$owned.rarity', { $literal: card.rarity }] },
        { $eq: [{ $ifNull: ['$$owned.variant', null] }, null] },
      ] },
    } };
    const owned = { $ifNull: [{ $arrayElemAt: [
      { $map: { input: matching, as: 'owned', in: { $ifNull: ['$$owned.count', 0] } } }, 0
    ] }, 0] };
    return { $mergeObjects: [{ $literal: card }, { ownedCount: { $add: [owned, occurrence] } }] };
  });
  return { $mergeObjects: [{ $literal: receipt }, { cards }] };
}

// Fold each unique reward into the current array, using the first matching
// non-variant stack. This grants exactly the requested quantity even if older
// data has duplicate stacks, and never alters locked/variant metadata.
function claimPipeline(receipt) {
  const now = receipt.claimedAt;
  const awards = collapse(receipt.cards).map(c => ({
    _id: new mongoose.Types.ObjectId(), ...c, variant: null, locked: false,
    firstAcquiredAt: now, lastAcquiredAt: now,
  }));
  return [{ $set: {
    cards: { $reduce: {
      input: { $literal: awards },
      initialValue: { $ifNull: ['$cards', []] },
      in: { $let: {
        vars: { award: '$$this', inventory: '$$value' },
        in: { $let: {
          vars: { index: { $indexOfArray: [
            { $map: { input: '$$inventory', as: 'card', in: { $and: [
              { $eq: ['$$card.name', '$$award.name'] },
              { $eq: ['$$card.rarity', '$$award.rarity'] },
              { $eq: [{ $ifNull: ['$$card.variant', null] }, null] },
            ] } } }, true,
          ] } },
          in: { $cond: [
            { $eq: ['$$index', -1] },
            { $concatArrays: ['$$inventory', ['$$award']] },
            { $map: {
              input: { $range: [0, { $size: '$$inventory' }] },
              as: 'i',
              in: { $let: {
                vars: { card: { $arrayElemAt: ['$$inventory', '$$i'] } },
                in: { $cond: [
                  { $eq: ['$$i', '$$index'] },
                  { $mergeObjects: ['$$card', {
                    count: { $add: [{ $ifNull: ['$$card.count', 0] }, '$$award.count'] },
                    lastAcquiredAt: now,
                  }] },
                  '$$card',
                ] },
              } },
            } },
          ] },
        } },
      } },
    } },
    'xmas2.specialPulls': { $concatArrays: [
      { $ifNull: ['$xmas2.specialPulls', []] }, [receiptExpression(receipt)],
    ] },
    updatedAt: now,
  } }];
}

async function read(userId) {
  const doc = await User.findOne({ id: String(userId) })
    .select('xmas2.adventClaims xmas2.specialPulls').lean().exec();
  return doc ? {
    adventClaims: doc.xmas2?.adventClaims || [],
    specialPulls: doc.xmas2?.specialPulls || [],
  } : null;
}

async function claim(userId, kind, { now = new Date(), random = Math.random, options = settings, colour } = {}) {
  const def = definition(kind);
  if (!def) return { ok: false, message: 'That Christmas pull does not exist.' };
  const current = await read(userId);
  if (!current) return { ok: false, message: 'Your inventory was not found. Please run /login first.' };
  const prior = receiptFor(current.specialPulls, kind);
  if (prior) return { ok: true, already: true, receipt: prior };
  if (!available(kind, current.adventClaims, current.specialPulls, now, options)) {
    return { ok: false, message: 'Open the corresponding Advent gift during the Christmas Gift Calendar first.' };
  }
  if (kind === 'christmas' && !presentFor(colour)) {
    return { ok: false, message: 'Select Blue or Pink before opening your Christmas Day present.' };
  }
  // Build the entire pack before writing. Missing Holodori artwork cannot
  // consume the claim or partially award a pack.
  const receipt = { kind, claimedAt: now, cards: buildCards(kind, String(userId), random, { colour }) };
  const result = await User.collection.updateOne({
    id: String(userId),
    'xmas2.adventClaims.day': def.day,
    'xmas2.specialPulls.kind': { $ne: kind },
  }, claimPipeline(receipt));
  if (result.matchedCount) {
    // The write already succeeded even if the projection fails. Never reroll
    // and never report an unsuccessful grant because a receipt read failed.
    const saved = await read(userId).catch(error => {
      console.error('[xmas] Could not read saved special pull receipt:', error);
      return null;
    });
    return { ok: true, already: false, receipt: receiptFor(saved?.specialPulls, kind) || receipt };
  }
  const latest = await read(userId);
  const previous = receiptFor(latest?.specialPulls, kind);
  if (previous) return { ok: true, already: true, receipt: previous };
  return { ok: false, message: 'Your Christmas gift status changed. Refresh the hub and try again.' };
}

module.exports = { PULLS, EVE_CARDS, presentFor, definition, receiptFor, available, buildCards, claimPipeline, read, claim };
