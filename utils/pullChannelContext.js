'use strict';

// Discord API channel types: announcement/public/private thread, forum, media.
const THREAD_RATE_MULTIPLIER = 0.20;
const THREAD_TYPES = new Set([10, 11, 12]);
const CHANNEL_TYPES = new Set([0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15, 16]);
const FORUM_TYPES = new Set([15, 16]);
const HIGH_RARITIES = new Set(['OSR', 'SY', 'UR', 'OUR', 'HR', 'BDAY', 'SEC']);

function classify(channel, id) {
  if (!channel || String(channel.id) !== id || !CHANNEL_TYPES.has(channel.type)) return null;
  const isThread = THREAD_TYPES.has(channel.type) || channel.isThread?.() === true;
  const inThread = isThread || FORUM_TYPES.has(channel.type);
  const parentId = channel.parentId ?? channel.parent_id;
  return {
    inThread,
    validationChannelId: isThread && parentId ? String(parentId) : id,
    rateMultiplier: inThread ? THREAD_RATE_MULTIPLIER : 1,
    channelType: channel.type,
    channelResolved: true,
    needsParent: isThread && !parentId,
  };
}

async function getPullChannelContext(interaction) {
  const id = String(interaction?.channelId || '');
  const cached = classify(interaction?.channel, id);
  if (cached && !cached.needsParent) return cached;

  // Recover channel type/parent when Discord.js lacks a complete cache entry.
  if (id) {
    try {
      const channel = await interaction.client.channels.fetch(id, { force: true });
      const context = classify(channel, id);
      if (context) {
        console.info('[pull-channel] recovered channel', { channelId: id, channelType: context.channelType, inThread: context.inThread });
        return context;
      }
    } catch (error) {
      console.warn('[pull-channel] channel fetch failed', { channelId: id, error: error?.message });
    }
  }

  // Never reject a pull merely because Discord cannot resolve the channel.
  // A missing parent still uses the thread ID for existing event validation.
  // Unknown channel types must never receive unrestricted odds.
  if (cached) return cached;
  console.warn('[pull-channel] unresolved channel; using restricted rates', { channelId: id });
  return {
    inThread: true,
    validationChannelId: id,
    rateMultiplier: THREAD_RATE_MULTIPLIER,
    channelType: null,
    channelResolved: false,
    needsParent: false,
  };
}

function logThreadPullResult(interaction, context, cards, details = {}) {
  if (!context?.inThread) return;
  const rarities = cards.map(card => String(card?.rarity || '').toUpperCase()).filter(rarity => HIGH_RARITIES.has(rarity));
  if (!rarities.length) return;
  console.info('[pull-channel] high-rarity thread result', {
    userId: interaction.user.id,
    interactionId: interaction.id,
    channelId: interaction.channelId,
    channelType: context.channelType,
    channelResolved: context.channelResolved,
    ...details,
    rarities,
  });
}

module.exports = { getPullChannelContext, logThreadPullResult };
