'use strict';

// Discord API channel types: announcement/public/private thread, forum, media.
const THREAD_TYPES = new Set([10, 11, 12]);
const CHANNEL_TYPES = new Set([0, 1, 2, 3, 4, 5, 10, 11, 12, 13, 14, 15, 16]);
const FORUM_TYPES = new Set([15, 16]);
const HIGH_RARITIES = new Set(['OSR', 'SY', 'UR', 'OUR', 'HR', 'BDAY', 'SEC']);

function classify(channel, id) {
  if (!channel || String(channel.id) !== id || !CHANNEL_TYPES.has(channel.type)) return null;
  const inThread = THREAD_TYPES.has(channel.type) || FORUM_TYPES.has(channel.type) || channel.isThread?.() === true;
  if (THREAD_TYPES.has(channel.type) && !channel.parentId) return null;
  return {
    inThread,
    validationChannelId: inThread && channel.parentId ? String(channel.parentId) : id,
    rateMultiplier: inThread ? 0 : 1,
    channelType: channel.type,
  };
}

async function getPullChannelContext(interaction) {
  const id = String(interaction?.channelId || '');
  if (!id) return null;
  let context = classify(interaction.channel, id);
  if (context) return context;
  // Use the actual Discord channel rather than treating an unresolved cache
  // entry as a normal text channel. Failure stops the command before quota use.
  try {
    const channel = await interaction.client.channels.fetch(id, { force: true });
    context = classify(channel, id);
    if (context) {
      console.info('[pull-channel] recovered uncached channel', { channelId: id, channelType: context.channelType, inThread: context.inThread });
      return context;
    }
  } catch (error) {
    console.warn('[pull-channel] channel fetch failed', { channelId: id, error: error?.message });
  }
  console.warn('[pull-channel] unable to classify channel', { channelId: id });
  return null;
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
    ...details,
    rarities,
  });
}

module.exports = { getPullChannelContext, logThreadPullResult };
