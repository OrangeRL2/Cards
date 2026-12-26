'use strict';

// Small-payload inventory reads and writes.
//
// A User document holds the whole card collection (about 1 MB for the largest
// players), so User.findOne({ id }) downloads all of it even when a command needs
// one rarity, a total, or a pending live. On MongoDB Atlas Free every one of
// those bytes counts toward the rolling 10 GB / 7 day transfer allowance.
// These helpers do the filtering and counting inside MongoDB instead.
const User = require('../models/User');

const upper = value => String(value ?? '').trim().toUpperCase();

function cardShape(dates) {
  const shape = {
    _id: '$$card._id',
    name: '$$card.name',
    rarity: '$$card.rarity',
    count: '$$card.count',
    // Send these only when they carry information.
    variant: { $ifNull: ['$$card.variant', '$$REMOVE'] },
    locked: { $cond: [{ $eq: ['$$card.locked', true] }, true, '$$REMOVE'] },
  };
  if (dates) {
    shape.firstAcquiredAt = '$$card.firstAcquiredAt';
    shape.lastAcquiredAt = '$$card.lastAcquiredAt';
  }
  return shape;
}

/**
 * Load part of an inventory.
 *   rarities:      only these rarities (case-insensitive); null = every rarity
 *   lockedOnly:    only locked stacks
 *   acquiredSince: only stacks whose lastAcquiredAt is at or after this Date
 *   dates:         include firstAcquiredAt / lastAcquiredAt
 *   totals:        also return totalCards / lockedTotal for the WHOLE inventory
 * Returns null if the user does not exist. stackCount is always the size of the
 * whole inventory, so "you have no cards" checks still work on a filtered list.
 */
async function loadInventory(userId, {
  rarities = null, lockedOnly = false, acquiredSince = null,
  dates = false, totals = false, session = null,
} = {}) {
  const all = { $ifNull: ['$cards', []] };
  const conditions = [];
  if (rarities) conditions.push({ $in: [{ $toUpper: '$$card.rarity' }, [...rarities].map(upper)] });
  if (lockedOnly) conditions.push({ $eq: ['$$card.locked', true] });
  if (acquiredSince) conditions.push({ $gte: ['$$card.lastAcquiredAt', acquiredSince] });
  const input = conditions.length
    ? { $filter: { input: all, as: 'card', cond: { $and: conditions } } }
    : all;

  const project = {
    _id: 0,
    stackCount: { $size: all },
    cards: { $map: { input, as: 'card', in: cardShape(dates) } },
  };
  if (totals) {
    project.totalCards = { $sum: '$cards.count' };
    project.lockedTotal = { $sum: { $map: {
      input: { $filter: { input: all, as: 'card', cond: { $eq: ['$$card.locked', true] } } },
      as: 'card', in: '$$card.count',
    } } };
  }

  const query = User.aggregate([{ $match: { id: String(userId) } }, { $project: project }]);
  if (session) query.session(session);
  const rows = await query.exec();
  return rows[0] ?? null;
}

/** Which of these rarities does the user own at least one copy of? Returns a Set. */
async function loadOwnedRarities(userId, rarities, { includeLocked = false } = {}) {
  const conditions = [
    { $in: ['$$card.rarity', [...rarities]] },
    { $gt: ['$$card.count', 0] },
  ];
  if (!includeLocked) conditions.push({ $ne: ['$$card.locked', true] });
  const rows = await User.aggregate([
    { $match: { id: String(userId) } },
    { $project: { _id: 0, rarities: { $setUnion: [{ $map: {
      input: { $filter: { input: { $ifNull: ['$cards', []] }, as: 'card', cond: { $and: conditions } } },
      as: 'card', in: '$$card.rarity',
    } }, []] } } },
  ]).exec();
  return new Set(rows[0]?.rarities || []);
}

/** Unfinished lives and saved resend options, without the card collection. */
async function loadLiveState(userId) {
  const rows = await User.aggregate([
    { $match: { id: String(userId) } },
    { $project: {
      _id: 0,
      lastLiveOptions: 1,
      pendingAttempts: { $filter: {
        input: { $ifNull: ['$pendingAttempts', []] }, as: 'attempt',
        cond: { $ne: ['$$attempt.resolved', true] },
      } },
    } },
  ]).exec();
  return rows[0] ?? null;
}

/**
 * Give copies of one card without reading the inventory.
 * `variant: undefined` matches any variant; `variant: null` matches only stacks
 * that have none. Each write is a single atomic update, and the push is guarded
 * so that two simultaneous grants cannot create duplicate stacks.
 */
async function grantCard(userId, { name, rarity, count = 1, variant }, { session = null, now = new Date() } = {}) {
  const id = String(userId);
  const options = session ? { session } : {};
  const match = { name, rarity };
  if (variant !== undefined) match.variant = variant || null;

  const increment = () => User.updateOne(
    { id, cards: { $elemMatch: match } },
    { $inc: { 'cards.$.count': count }, $set: { 'cards.$.lastAcquiredAt': now } },
    options
  ).exec();
  const push = () => User.updateOne(
    { id, cards: { $not: { $elemMatch: match } } },
    { $push: { cards: { name, rarity, variant: variant || null, count, firstAcquiredAt: now, lastAcquiredAt: now } } },
    options
  ).exec();

  if ((await increment()).matchedCount) return { created: false };
  if ((await push()).matchedCount) return { created: true };
  // Either the user is new, or a simultaneous grant has just added this stack.
  await User.updateOne({ id }, { $setOnInsert: { id } }, { ...options, upsert: true }).exec();
  if ((await push()).matchedCount) return { created: true };
  if ((await increment()).matchedCount) return { created: false };
  throw new Error(`Could not grant [${rarity}] ${name} to ${id}`);
}

/**
 * Remove copies from stacks already validated inside the same transaction, then
 * drop empty stacks. spends: [{ card, count }], with cards from loadInventory().
 * One database operation regardless of how many different cards are spent.
 */
async function spendCards(userId, spends, { session }) {
  if (!session) throw new Error('spendCards must run inside a transaction');
  if (!spends.length) return;
  const $inc = {};
  const arrayFilters = [];
  spends.forEach(({ card, count }, i) => {
    $inc[`cards.$[c${i}].count`] = -count;
    arrayFilters.push(card._id
      ? { [`c${i}._id`]: card._id }
      : { [`c${i}.name`]: card.name, [`c${i}.rarity`]: card.rarity });
  });
  const result = await User.updateOne({ id: String(userId) }, { $inc }, { arrayFilters, session }).exec();
  if (!result.modifiedCount) throw new Error('Your inventory changed. Please try again.');
  await User.updateOne(
    { id: String(userId) }, { $pull: { cards: { count: { $lte: 0 } } } }, { session }
  ).exec();
}

module.exports = {
  loadInventory, loadOwnedRarities, loadLiveState, grantCard, spendCards,
};
