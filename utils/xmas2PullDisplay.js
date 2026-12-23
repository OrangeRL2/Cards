'use strict';

// Display-only equivalent of the single-pack /pull result. No draw, quota,
// pity or inventory mutations live here. Keep normal pull commands untouched.
const { EmbedBuilder } = require('discord.js');
const { resolveCardColor, getAttributeEmoji } = require('../config/holomemColor');
const Advent = require('./xmas2Advent');
const { buildHolodoriImageUrl } = require('./holodoriLoginReward');
const IMAGE_BASE = process.env.IMAGE_BASE || 'http://152.69.195.48/images';
const ANIMATION_MS = 1200;

function imageUrl(card, kind) {
  return kind === 'christmas' ? buildHolodoriImageUrl(card, IMAGE_BASE) : Advent.cardImageUrl(card);
}
function attributeTag(card) {
  const cc = resolveCardColor(card.name, card.rarity);
  const emoji = cc ? getAttributeEmoji(cc) : '';
  return emoji ? ` ${emoji}` : '';
}
function escapeLinkText(text) {
  return String(text).replace(/[\\\[\]]/g, '\\$&');
}
function wrapPage(page, length) {
  const n = Number.isSafeInteger(page) ? page : 0;
  return ((n % length) + length) % length;
}
function pageEmbed(receipt, index, username) {
  const cards = receipt.cards;
  const it = cards[index];
  const list = cards.map(c => {
    const count = Number.isSafeInteger(c.ownedCount) && c.ownedCount > 0 ? ` - #${c.ownedCount}` : '';
    return `[${c.rarity}] - [${escapeLinkText(c.name)}](${imageUrl(c, receipt.kind)})${attributeTag(c)}${count}`;
  }).join('\n');
  return new EmbedBuilder()
    .setTitle(`Card: ${index + 1} **[${it.rarity}]** - ${it.name}${attributeTag(it)}`)
    .setDescription(list.slice(0, 4096))
    .setColor(0x87CEFA)
    .addFields({ name: 'Christmas pulls remaining', value: '0', inline: true })
    // The same local-image transport used by /pull converts this URL into an
    // attachment whenever the artwork is on disk. Remote-only assets still work.
    .setImage(imageUrl(it, receipt.kind))
    .setURL(imageUrl(it, receipt.kind))
    .setFooter({ text: `Card: ${index + 1} / ${cards.length}\nPull by: ${username}` });
}
function loadingView(settings = {}) {
  let gif = `${IMAGE_BASE.replace(/\/$/, '')}/XMAS2/pull.gif`;
  try {
    const configured = new URL(String(settings.xmas2PullGifUrl || '').trim());
    if (['https:', 'http:'].includes(configured.protocol)) gif = configured.href;
  } catch { /* ordinary pull GIF */ }
  return { content: null, embeds: [
    new EmbedBuilder().setTitle('*PULLING...*').setColor(0x00BBFF).setImage(gif)
  ], attachments: [], components: [] };
}
async function finishAnimation(shownAt) {
  const delay = ANIMATION_MS - (Date.now() - shownAt);
  if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
}
function previewCards(cards) {
  const seen = new Map();
  return cards.map(card => {
    const key = JSON.stringify([card.rarity, card.name]);
    const ownedCount = (seen.get(key) || 0) + card.count;
    seen.set(key, ownedCount);
    return { ...card, ownedCount };
  });
}

module.exports = { wrapPage, pageEmbed, loadingView, finishAnimation, previewCards };
