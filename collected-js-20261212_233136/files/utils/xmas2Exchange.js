'use strict';
// Christmas 2026: atomic numbered-Padoru exchanges and single-use reward tickets.
// Both the Padoru deduction + ticket issue, and ticket redemption + card delivery,
// happen in ONE MongoDB user-document update. No cross-document transaction needed.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const User = require('../models/User');
const { NUMBERED_PADORUS } = require('../config/xmas2');
const { REWARDS, getReward, VOUCHER_DEADLINE_AT } = require('../config/xmasRewards');
const SHOP_ITEMS = require('../config/shop-items');
let config = {};
try { config = require('../config.json'); } catch (_) { /* test/development without local config.json */ }

const ART_ROOT = path.join(__dirname, '..', 'assets', 'images');
const BY_NUMBER = new Map(NUMBERED_PADORUS.map(card => [card.number, card]));
const HIGH_TIER_UP = new Set(Object.values(SHOP_ITEMS)
  .filter(item => item.rarity === 'UP' && Number(item.cost) >= 30000)
  .map(item => item.image));

function claimLimit(reward) { return reward.maxClaims || 1; }
function claimsFor(data, key) {
  const raw = data?.xmas2?.claims;
  return Number(raw instanceof Map ? raw.get(key) : raw?.[key]) || 0;
}
function ticketsFor(data) { return Array.isArray(data?.xmas2?.tickets) ? data.xmas2.tickets : []; }
function deadlineOpen(now = new Date()) { return now.getTime() < Date.parse(VOUCHER_DEADLINE_AT); }
function exchangeOpen(now = new Date(), settings = config) {
  if (!deadlineOpen(now)) return false;
  if (settings.xmas2ForceActive === true) return true;
  const start = Date.parse(settings.xmas2StartAt);
  const end = Date.parse(settings.xmas2EndAt);
  if (Number.isFinite(start) && Number.isFinite(end) && start < end && now.getTime() >= start) return true;
  // If only an end date was supplied, don't open early accidentally. Once the
  // Padoru event has ended, allow exchanges until the ticket deadline.
  return Number.isFinite(end) && now.getTime() >= end;
}
function validateNumbers(reward, numbers) {
  if (!reward) return 'Unknown reward.';
  if (!Array.isArray(numbers) || numbers.length !== reward.cost) return `Select exactly ${reward.cost} Padorus.`;
  if (new Set(numbers).size !== reward.cost || numbers.some(n => !BY_NUMBER.has(n))) return 'Each chosen Padoru must have a different number between 1 and 20.';
  for (const group of reward.requiredGroups) {
    if (!group.some(n => numbers.includes(n))) return `Your submitted cards must include ${group.map(n => `Padoru ${n}`).join(' or ')}.`;
  }
  return null;
}
function pickStacks(data, numbers) {
  const cards = data?.cards || [];
  const selected = [];
  for (const number of numbers) {
    const name = BY_NUMBER.get(number).name;
    const idx = cards.findIndex(card => card.name === name && card.rarity === 'XMAS2' &&
      (card.variant === undefined || card.variant === null) && !card.locked && Number(card.count) >= 1);
    if (idx === -1) return null;
    selected.push({ idx, number, name });
  }
  return selected;
}
function indexedMap(cardsExpr, targetIndices, update) {
  return { $map: {
    input: { $range: [0, { $size: cardsExpr }] }, as: 'i',
    in: { $let: { vars: { card: { $arrayElemAt: [cardsExpr, '$$i'] } }, in: {
      $cond: [{ $in: ['$$i', targetIndices] }, update, '$$card'],
    } } },
  } };
}
function awardTicketPipeline(selected, reward, ticket) {
  const spent = indexedMap('$cards', selected.map(s => s.idx),
    { $mergeObjects: ['$$card', { count: { $subtract: ['$$card.count', 1] } }] });
  return [{ $set: {
    cards: spent,
    [`xmas2.claims.${reward.key}`]: { $add: [{ $ifNull: [`$xmas2.claims.${reward.key}`, 0] }, 1] },
    'xmas2.tickets': { $concatArrays: [{ $ifNull: ['$xmas2.tickets', []] }, [ticket]] },
  } }];
}
function exchangeFilter(userId, reward, selected) {
  const conditions = selected.map(s => ({
    [`cards.${s.idx}.name`]: s.name,
    [`cards.${s.idx}.rarity`]: 'XMAS2',
    [`cards.${s.idx}.variant`]: null,
    [`cards.${s.idx}.locked`]: { $ne: true },
    [`cards.${s.idx}.count`]: { $gte: 1 },
  }));
  return {
    id: String(userId),
    $expr: { $lt: [{ $ifNull: [`$xmas2.claims.${reward.key}`, 0] }, claimLimit(reward)] },
    ...(conditions.length ? { $and: conditions } : {}),
  };
}
async function exchange(userId, key, numbers, { now = new Date(), settings = config } = {}) {
  const reward = getReward(key);
  const error = validateNumbers(reward, numbers);
  if (error) return { ok: false, message: error };
  if (!exchangeOpen(now, settings)) return { ok: false, message: 'Christmas exchanges are currently closed.' };
  const data = await User.findOne({ id: String(userId) }).select('cards xmas2').lean().exec();
  if (!data) return { ok: false, message: 'No inventory found.' };
  if (claimsFor(data, reward.key) >= claimLimit(reward)) return { ok: false, message: 'You have already claimed the maximum number of tickets for this reward.' };
  const selected = pickStacks(data, numbers);
  if (!selected) return { ok: false, message: 'One or more selected Padorus are missing, locked, or already used.' };
  const ticket = {
    id: crypto.randomUUID(), category: reward.key, issuedAt: now,
    redeemedAt: null, redeemedCard: null, surrenderedNumbers: [...numbers].sort((a, b) => a - b),
  };
  const result = await User.collection.updateOne(
    exchangeFilter(userId, reward, selected), awardTicketPipeline(selected, reward, ticket)
  );
  if (!result.matchedCount) return { ok: false, message: 'Your inventory or claim limit changed. Nothing was exchanged. Refresh and try again.' };
  return { ok: true, ticket, reward };
}
function rewardFolder(key) {
  if (key === 'signed5' || key === 'unsigned5') return ['HOLODORI', '★★★★★'];
  const reward = getReward(key);
  if (!reward) return null;
  return [reward.key === 'bday' ? 'BDAY' : reward.key.toUpperCase()];
}
function eligibleRewardCards(key) {
  const parts = rewardFolder(key);
  if (!parts) return [];
  let names;
  try { names = fs.readdirSync(path.join(ART_ROOT, ...parts)); } catch { return []; }
  const result = [];
  const seen = new Set();
  for (const file of names) {
    if (!/\.(png|jpe?g|gif)$/i.test(file)) continue;
    const name = file.replace(/\.(png|jpe?g|gif)$/i, '');
    if (!name || seen.has(name.toLowerCase())) continue;
    if (key === 'up' && HIGH_TIER_UP.has(name)) continue;
    if (key === 'signed5' || key === 'unsigned5') {
      const match = name.match(/\s(\d{3})$/);
      if (!match) continue;
      const signed = Number(match[1]) % 2 === 0;
      if (signed !== (key === 'signed5')) continue;
    }
    seen.add(name.toLowerCase());
    result.push(name);
  }
  return result.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}
function cardRarity(key) { return key === 'signed5' || key === 'unsigned5' ? '★★★★★' : key.toUpperCase(); }
function searchRewardCards(key, raw) {
  const query = String(raw || '').trim().toLowerCase();
  if (!query) return [];
  const candidates = eligibleRewardCards(key).filter(name => name.toLowerCase().includes(query));
  return candidates.sort((a, b) => (a.toLowerCase() === query ? -1 : 0) - (b.toLowerCase() === query ? -1 : 0) || a.localeCompare(b, 'en'));
}
function redeemFilter(userId, ticket, existingIndex, name, rarity) {
  const filter = {
    id: String(userId),
    'xmas2.tickets': { $elemMatch: { id: ticket.id, category: ticket.category, redeemedAt: null } },
  };
  if (existingIndex >= 0) {
    filter[`cards.${existingIndex}.name`] = name;
    filter[`cards.${existingIndex}.rarity`] = rarity;
    filter[`cards.${existingIndex}.variant`] = null;
  } else filter.cards = { $not: { $elemMatch: { name, rarity, variant: null } } };
  return filter;
}
function redeemPipeline(ticketId, existingIndex, name, rarity, now) {
  const newCard = { _id: new mongoose.Types.ObjectId(), name, rarity, variant: null,
    count: 1, locked: false, firstAcquiredAt: now, lastAcquiredAt: now };
  const cards = existingIndex >= 0 ? indexedMap('$cards', [existingIndex],
    { $mergeObjects: ['$$card', { count: { $add: ['$$card.count', 1] }, lastAcquiredAt: now }] })
    : { $concatArrays: ['$cards', [newCard]] };
  return [{ $set: {
    cards,
    'xmas2.tickets': { $map: {
      input: { $ifNull: ['$xmas2.tickets', []] }, as: 'ticket',
      in: { $cond: [{ $eq: ['$$ticket.id', ticketId] },
        { $mergeObjects: ['$$ticket', { redeemedAt: now, redeemedCard: { name, rarity } }] },
        '$$ticket'] },
    } },
  } }];
}
async function redeem(userId, ticketId, cardName, { now = new Date() } = {}) {
  if (!deadlineOpen(now)) return { ok: false, message: 'The Christmas ticket redemption deadline has passed.' };
  const user = await User.findOne({ id: String(userId) }).select('cards xmas2').lean().exec();
  const ticket = ticketsFor(user).find(t => t.id === ticketId && !t.redeemedAt);
  if (!ticket) return { ok: false, message: 'This ticket is unavailable or has already been redeemed.' };
  const names = eligibleRewardCards(ticket.category);
  const name = names.find(n => n.toLowerCase() === String(cardName || '').trim().toLowerCase());
  if (!name) return { ok: false, message: 'That card is not eligible for this ticket or its artwork is unavailable.' };
  const rarity = cardRarity(ticket.category);
  const existingIndex = (user.cards || []).findIndex(c => c.name === name && c.rarity === rarity && c.variant == null);
  const result = await User.collection.updateOne(
    redeemFilter(userId, ticket, existingIndex, name, rarity),
    redeemPipeline(ticket.id, existingIndex, name, rarity, now)
  );
  if (!result.matchedCount) return { ok: false, message: 'Your ticket or inventory changed. No ticket was spent; refresh and try again.' };
  return { ok: true, ticketId: ticket.id, category: ticket.category, card: { name, rarity } };
}
module.exports = {
  exchange, redeem, exchangeOpen, deadlineOpen, validateNumbers,
  claimLimit, claimsFor, ticketsFor, eligibleRewardCards, searchRewardCards, cardRarity,
  pickStacks, exchangeFilter, awardTicketPipeline, redeemFilter, redeemPipeline,
};
