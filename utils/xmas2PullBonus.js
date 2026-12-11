'use strict';

// Christmas 2026 Padoru bonus slot, separate from the normal eight-card pack.
// The new slot is dormant until explicitly configured. It does not alter
// the existing EV extra slot or the Halloween/Summer bonus mechanics.
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config.json');
const { NUMBERED_PADORUS, PADORU_X } = require('../config/xmas2');

const ASSET_ROOT = path.join(__dirname, '..', 'assets', 'images');
const ELIGIBLE_CARDS = Object.freeze([
  ...NUMBERED_PADORUS.map(card => Object.freeze({
    name: card.name,
    rarity: card.rarity,
    artRarity: 'XMAS2',
    weight: card.ratePercent,
  })),
  Object.freeze({
    name: PADORU_X.name,
    rarity: PADORU_X.rarity,
    artRarity: PADORU_X.artRarity,
    weight: PADORU_X.ratePercent,
  }),
]);

const TOTAL_WEIGHT = ELIGIBLE_CARDS.reduce((total, card) => total + card.weight, 0);
if (Math.abs(TOTAL_WEIGHT - 100) > 1e-7) {
  throw new Error(`XMAS2 Padoru probabilities must sum to 100%, got ${TOTAL_WEIGHT}`);
}

function isXmas2PullActive(now = new Date(), settings = config) {
  if (settings.xmas2ForceActive === true) return true;
  // No start/end dates are set yet, so the event must not activate by accident.
  if (typeof settings.xmas2StartAt !== 'string' || typeof settings.xmas2EndAt !== 'string') {
    return false;
  }
  const start = Date.parse(settings.xmas2StartAt);
  const end = Date.parse(settings.xmas2EndAt);
  const current = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return Number.isFinite(start) && Number.isFinite(end) && Number.isFinite(current)
    && start < end && current >= start && current < end;
}

function getXmas2BonusChance(settings = config) {
  // Fraction per paid pack: 0.01 = 1%. Unset by design until the rate is agreed.
  if (typeof settings.xmas2BonusChance !== 'number' ||
      !Number.isFinite(settings.xmas2BonusChance)) return 0;
  return Math.min(1, Math.max(0, settings.xmas2BonusChance));
}

function findArtworkFiles() {
  const filesByRarity = new Map();
  for (const rarity of ['XMAS2', 'XMAS']) {
    const dir = path.join(ASSET_ROOT, rarity);
    let files = [];
    try { files = fs.readdirSync(dir); } catch { /* no artwork installed yet */ }
    const byName = new Map();
    for (const file of files) {
      if (!/\.(png|jpe?g|gif)$/i.test(file)) continue;
      const stem = file.slice(0, -path.extname(file).length);
      if (!byName.has(stem)) byName.set(stem, file);
    }
    filesByRarity.set(rarity, byName);
  }

  return ELIGIBLE_CARDS.map(card => {
    const filename = filesByRarity.get(card.artRarity)?.get(card.name);
    return filename ? {
      ...card,
      file: path.join(ASSET_ROOT, card.artRarity, filename),
      relativeImagePath: `${card.artRarity}/${filename}`,
    } : { ...card, file: null, relativeImagePath: null };
  });
}

// In the configured Discord channel only, Fubuki's Padoru X2 has a 50%
// relative rate boost (0.01% -> 0.015%). The remaining ordinary cards are
// scaled proportionally so probabilities still sum to exactly 100%.
const X2_CHANNEL_BOOST_MULTIPLIER = 1.5;

function getXmas2PadoruX2RatePercent(channelId = null, settings = config) {
  const configuredId = settings?.xmas2PadoruX2BoostChannelId;
  const boosted = typeof configuredId === 'string' && /^\d{17,20}$/.test(configuredId.trim())
    && channelId != null && String(channelId) === configuredId.trim();
  return PADORU_X.ratePercent * (boosted ? X2_CHANNEL_BOOST_MULTIPLIER : 1);
}

function selectPadoru(rng = Math.random, { channelId = null, settings = config } = {}) {
  const x2Weight = getXmas2PadoruX2RatePercent(channelId, settings);
  const ordinaryTotal = TOTAL_WEIGHT - PADORU_X.ratePercent;
  const ordinaryScale = (TOTAL_WEIGHT - x2Weight) / ordinaryTotal;
  let target = rng() * TOTAL_WEIGHT;
  for (const card of ELIGIBLE_CARDS) {
    const weight = card.name === PADORU_X.name ? x2Weight : card.weight * ordinaryScale;
    target -= weight;
    if (target < 0) return card;
  }
  return ELIGIBLE_CARDS[ELIGIBLE_CARDS.length - 1];
}

let warnedArtworkMissing = false;
function rollXmas2ExtraSlot({ now = new Date(), rng = Math.random, settings = config, channelId = null } = {}) {
  if (!isXmas2PullActive(now, settings)) return null;
  const chance = getXmas2BonusChance(settings);
  if (chance <= 0 || rng() >= chance) return null;

  // Preserve the agreed odds: missing artwork must never silently reweight the
  // pool toward whatever cards happen to be present on disk.
  const art = findArtworkFiles();
  const missing = art.filter(card => !card.file).map(card => card.name);
  if (missing.length) {
    if (!warnedArtworkMissing) {
      console.warn(`[xmas2] bonus draw skipped: missing artwork for ${missing.join(', ')}`);
      warnedArtworkMissing = true;
    }
    return null;
  }
  warnedArtworkMissing = false;

  const selected = selectPadoru(rng, { channelId, settings });
  const image = art.find(card => card.name === selected.name);
  return {
    rarity: selected.rarity,
    file: image.file,
    relativeImagePath: image.relativeImagePath,
    slot: 'extra',
  };
}

module.exports = {
  ELIGIBLE_CARDS,
  isXmas2PullActive,
  getXmas2BonusChance,
  findArtworkFiles,
  selectPadoru,
  getXmas2PadoruX2RatePercent,
  rollXmas2ExtraSlot,
};
