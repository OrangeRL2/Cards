'use strict';

const STAR3 = '★★★';

function eligibleThreeStar(card) {
  return card && String(card.rarity) === STAR3 && !card.locked &&
    (card.variant === null || card.variant === undefined) &&
    Number.isFinite(Number(card.count)) && Number(card.count) > 0;
}

/** Duplicate-heavy auto-selection, optionally preserving one copy of every card. */
function chooseThreeStars(stacks, { cost = 10, keepOne = true, onlyCard = '' } = {}) {
  const wanted = String(onlyCard || '').trim().toLowerCase();
  const eligible = (stacks || []).filter(eligibleThreeStar).filter(c =>
    !wanted || String(c.name || '').trim().toLowerCase() === wanted
  ).map(c => ({
    _id: c._id,
    name: String(c.name),
    count: Number(c.count),
    available: Math.max(0, Number(c.count) - (keepOne ? 1 : 0)),
  })).filter(c => c.available > 0);

  // Prefer larger surplus stacks, and break ties predictably.
  eligible.sort((a, b) => b.available - a.available || a.name.localeCompare(b.name));
  const picked = [];
  let remaining = cost;
  for (const c of eligible) {
    if (!remaining) break;
    const quantity = Math.min(c.available, remaining);
    picked.push({ _id: c._id, name: c.name, qty: quantity });
    remaining -= quantity;
  }
  return remaining === 0 ? picked : null;
}

function matchReward(card, reward) {
  return { $and: [
    { $eq: [`${card}.name`, reward.name] },
    { $eq: [`${card}.rarity`, reward.rarity] },
    { $eq: [{ $ifNull: [`${card}.variant`, null] }, null] },
  ] };
}

/**
 * Single-document atomic combine: deduct exactly the selected embedded IDs,
 * remove zero-count stacks and append/increment the rolled card.
 * buildCombineQuery is an optimistic precondition so a concurrent gift/lock
 * change makes the combine fail rather than spending the wrong inventory.
 */
function buildCombineQuery(userId, selected) {
  return {
    id: String(userId),
    $and: selected.map(c => ({ cards: { $elemMatch: {
      _id: c._id, rarity: STAR3,
      variant: null,
      locked: { $ne: true },
      count: { $gte: c.qty },
    } } })),
  };
}

function buildCombinePipeline(selected, reward, now = new Date(), rewardId = null) {
  const cases = selected.map(c => ({
    case: { $eq: ['$$card._id', c._id] },
    then: { $subtract: ['$$card.count', c.qty] },
  }));
  const deducted = { $filter: {
    input: { $map: {
      input: '$cards', as: 'card', in: { $mergeObjects: [
        '$$card',
        { count: { $switch: { branches: cases, default: '$$card.count' } } },
      ] },
    } },
    as: 'card', cond: { $or: [
      { $gt: ['$$card.count', 0] },
      { $not: [{ $in: ['$$card._id', selected.map(c => c._id)] }] },
    ] },
  } };
  const matching = matchReward('$$card', reward);
  const updatedExisting = { $map: {
    input: '$$spent', as: 'card', in: { $cond: [
      matching,
      { $mergeObjects: ['$$card', {
        count: { $add: ['$$card.count', 1] },
        lastAcquiredAt: now,
      }] },
      '$$card',
    ] },
  } };
  const newReward = {
    ...(rewardId ? { _id: rewardId } : {}),
    name: reward.name, rarity: reward.rarity, variant: null,
    count: 1, locked: false, firstAcquiredAt: now, lastAcquiredAt: now,
  };
  return [{ $set: { cards: { $let: {
    vars: { spent: deducted },
    in: { $cond: [
      { $anyElementTrue: { $map: { input: '$$spent', as: 'card', in: matching } } },
      updatedExisting,
      { $concatArrays: ['$$spent', [newReward]] },
    ] },
  } } } }];
}

module.exports = { eligibleThreeStar, chooseThreeStars, buildCombineQuery, buildCombinePipeline };
