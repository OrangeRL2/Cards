const { installLocalImageTransport } = require('../../utils/localizeInteractionEmbeds');
const { showSecReveal } = require('../../utils/secReveal');
const { showSavedPull } = require('../../utils/pullDisplayRecovery');
const { startPullDisplayGuard } = require('../../utils/pullDisplayGuard');
// Commands/Utility/pull.js
const { SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const path = require('path');

const User = require('../../models/User');
const halEvent = require('../../utils/halEvent');
const { rollXmas2ExtraSlot } = require('../../utils/xmas2PullBonus');
const { choosePullLoadingGif } = require('../../utils/xmas2PullAnimation');
const { candyForPack } = require('../../utils/halCandy');
const { isTrickBoo } = require('../../config/halTarot');
const halPull = require('../../utils/halPullEffects');
const PullQuota = require('../../utils/pullQuota'); // helper with getUpdatedQuota, constants
const PullQuotaModel = require('../../models/PullQuota'); // direct model for atomic updates
const { consumeSpecialPulls, refundSpecialPulls } = require('../../utils/specialPullQueue');
const { drawPack } = require('../../utils/newWeightedDraw'); // original 8-slot draw

// tolerant import for drawPackSpecial (works with different export styles)
let drawPackSpecial;
try {
  const specialModule = require('../../utils/drawPackSpecial');
  drawPackSpecial = specialModule && (specialModule.drawPackSpecial || specialModule.default || specialModule);
  if (typeof drawPackSpecial !== 'function') {
    console.error('[pull] drawPackSpecial not available; special pulls will fallback to normal drawPack');
    drawPackSpecial = null;
  }
} catch (err) {
  console.error('[pull] failed to require drawPackSpecial', err);
  drawPackSpecial = null;
}

const inFlightInteractions = new Map(); // simple in-process idempotency guard
const IMAGE_BASE = process.env.IMAGE_BASE || 'http://152.69.195.48/images';
const PAGE_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes
const DEFAULT_GIF_DURATION_MS = 1200;

const gifs = [
  'https://media.discordapp.net/attachments/1046811248647475302/1437428233086963774/ppp.gif',
  'https://media.discordapp.net/attachments/1046811248647475302/1437428255249535096/ag.gif',
  'https://media.discordapp.net/attachments/1046811248647475302/1437428283217149962/hhw.gif',
  'https://media.discordapp.net/attachments/1046811248647475302/1437428356617338891/Roselia.gif',
  'https://media.discordapp.net/attachments/1046811248647475302/1437428386988556438/MyGO.gif',
  'https://cdn.discordapp.com/attachments/802431770023952406/1438516550628937819/Morf.gif',
  'https://cdn.discordapp.com/attachments/986110973574283265/1446127876339400724/ave_mujica.gif',
  'https://cdn.discordapp.com/attachments/986110973574283265/1441054422401683626/Pasupare.gif',
  'https://cdn.discordapp.com/attachments/802431770023952406/1443593296189456486/ras.gif'
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Find the most recent active special grant (24h) — returns lean doc or null.
 */
async function consumePulls(discordUserId, amount, allowEvent, specialLabel = null) {
  function computeNextRefill(doc) {
    if (!doc) return null;
    const now = Date.now();
    if (doc.lastRefill) {
      const lastRefillTs = new Date(doc.lastRefill).getTime();
      return Math.max(0, PullQuota.REFILL_INTERVAL_MS - (now - lastRefillTs));
    } else {
      return (doc.pulls >= PullQuota.MAX_STOCK) ? 0 : PullQuota.REFILL_INTERVAL_MS;
    }
  }

  if (specialLabel) {
    return consumeSpecialPulls(discordUserId, 1, amount);
  }

  // No specialLabel: fall back to existing logic (allowEvent toggles event pulls)
  if (allowEvent) {
    const { doc } = await PullQuota.getUpdatedQuota(discordUserId);
    if (!doc) {
      return {
        success: false,
        consumedFromEvent: 0,
        consumedFromTimed: 0,
        consumedFromSpecial: 0,
        doc: null,
        remainingEvent: 0,
        remainingTimed: 0,
        remainingSpecial: null,
        nextRefillInMs: null
      };
    }

    const needed = amount;
    // Reject insufficient balances without spending a partial number of pulls.
    if ((Number(doc.eventPulls || 0) + Number(doc.pulls || 0)) < needed) {
      return { success: false, consumedFromEvent: 0, consumedFromTimed: 0,
        consumedFromSpecial: 0, doc, remainingEvent: Number(doc.eventPulls || 0),
        remainingTimed: Number(doc.pulls || 0), remainingSpecial: null,
        nextRefillInMs: computeNextRefill(doc), reason: 'not_enough_pulls' };
    }
    let consumedFromEvent = 0;
    let consumedFromTimed = 0;

    if (doc.eventPulls >= needed) {
      consumedFromEvent = needed;
      doc.eventPulls -= consumedFromEvent;
    } else if (doc.eventPulls > 0) {
      consumedFromEvent = doc.eventPulls;
      doc.eventPulls = 0;
    }

    const remainingNeeded = needed - consumedFromEvent;
    if (remainingNeeded > 0 && doc.pulls > 0) {
      consumedFromTimed = Math.min(doc.pulls, remainingNeeded);
      const wasFullBefore = doc.pulls >= PullQuota.MAX_STOCK;
      doc.pulls = Math.max(0, doc.pulls - consumedFromTimed);
      if (wasFullBefore && consumedFromTimed > 0) doc.lastRefill = new Date();
    }

    await doc.save();

    const nextIn = computeNextRefill(doc);
    const success = (consumedFromEvent + consumedFromTimed) === needed;
    return {
      success,
      consumedFromEvent,
      consumedFromTimed,
      consumedFromSpecial: 0,
      doc,
      remainingEvent: doc.eventPulls,
      remainingTimed: doc.pulls,
      remainingSpecial: null,
      nextRefillInMs: nextIn
    };
  } else {
    const { doc } = await PullQuota.getUpdatedQuota(discordUserId);
    if (!doc) {
      return {
        success: false,
        consumedFromEvent: 0,
        consumedFromTimed: 0,
        consumedFromSpecial: 0,
        doc: null,
        remainingEvent: 0,
        remainingTimed: 0,
        remainingSpecial: null,
        nextRefillInMs: null
      };
    }

    if (doc.pulls >= amount) {
      const consumedFromTimed = amount;
      const wasFullBefore = doc.pulls >= PullQuota.MAX_STOCK;
      doc.pulls = Math.max(0, doc.pulls - consumedFromTimed);
      if (wasFullBefore) doc.lastRefill = new Date();
      await doc.save();

      const nextIn = computeNextRefill(doc);
      return {
        success: true,
        consumedFromEvent: 0,
        consumedFromTimed,
        consumedFromSpecial: 0,
        doc,
        remainingEvent: doc.eventPulls,
        remainingTimed: doc.pulls,
        remainingSpecial: null,
        nextRefillInMs: nextIn
      };
    }

    // No pulls available (timed) and not allowing event
    const nextIn = computeNextRefill(doc);
    return {
      success: false,
      consumedFromEvent: 0,
      consumedFromTimed: 0,
      consumedFromSpecial: 0,
      doc,
      remainingEvent: doc.eventPulls,
      remainingTimed: doc.pulls,
      remainingSpecial: null,
      nextRefillInMs: nextIn
    };
  }
}

/* Helpers for escaping and link-safe text */
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function escapeLinkText(text) {
  return text.replace(/([\\_*[\]()~`>#\-=|{}.!])/g, '\\$1');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('pull')
    .setDescription('Spend a single pull to draw one pack of cards.')
    .addBooleanOption(option =>
      option.setName('event')
        .setDescription('Allow using event pulls if timed pulls are insufficient (true or false).')
        .setRequired(false)
    )
    .addBooleanOption(option =>
      option.setName('special')
        .setDescription('Use the currently active special pulls (if any). Toggle to use special pulls.')
        .setRequired(false)
    ),
  requireOshi: true,

  async execute(interaction) {
    installLocalImageTransport(interaction);
    const displayGuard = startPullDisplayGuard(interaction, 'special-pull');
    try { await interaction.deferReply(); } catch (e) { /* ignore */ }

    if (inFlightInteractions.has(interaction.id)) {
      try { await interaction.editReply({ content: 'This interaction is already being processed. Please wait.' }); } catch (e) { /* ignore */ }
      return;
    }
    inFlightInteractions.set(interaction.id, Date.now());

    const gifUrl2 = choosePullLoadingGif(gifs);
    const loadingEmbed = new EmbedBuilder().setTitle('*PULLING...*').setColor(0x00BBFF).setImage(gifUrl2);
    let gifShownAt = Date.now();
    try { await interaction.editReply({ embeds: [loadingEmbed] }); gifShownAt = Date.now(); } catch (err) { /* ignore */ }

    displayGuard.stage('loading shown / checking account');
    const discordUserId = interaction.user.id;
    const amount = 1;
    const allowEvent = Boolean(interaction.options.getBoolean('event'));
    const useSpecial = Boolean(interaction.options.getBoolean('special'));

    const consumeLabelKey = useSpecial ? 'queue' : null;
    let drawToken = null;

    const halTarot = await halEvent.getEffect(discordUserId);
    const halContext = await halPull.createContext(discordUserId, halTarot);
    halContext.drawMode = useSpecial ? 'special' : 'normal';
    const halFactor = halTarot?.number === 7 ? 2 : (halTarot?.number === 16 ? 0.5 : 1);
    // Forum posts and all other Discord threads are base-rarity-only.
    const threadRateMultiplier = interaction?.channel?.isThread?.() ? 0 : 1;
    const halMagician = halTarot?.number === 1 && !(await halEvent.getState(discordUserId))?.magicianUsed;
    const halCost = halTarot?.number === 5 ? 2 : 1;

    // AUTHORITATIVE: consume pulls BEFORE drawing pack
    let consumeResult;
    try {
      // For consumption we pass the grant key (map key) if available so quotas decrement correctly
      const consumeLabel = consumeLabelKey || null;
      displayGuard.stage('consuming special pull quota');
      consumeResult = await consumePulls(discordUserId, amount * halCost, allowEvent, consumeLabel);
    } catch (err) {
      console.error('consumePulls error (pre-draw):', err);
      inFlightInteractions.delete(interaction.id);
      const elapsed = Date.now() - gifShownAt;
      if (elapsed < DEFAULT_GIF_DURATION_MS) await sleep(DEFAULT_GIF_DURATION_MS - elapsed);
      await interaction.editReply({ content: 'Failed to consume pulls. Please try again later.', components: [] }).catch(() => null);
      return;
    }

    if (consumeResult.success && useSpecial) {
      drawToken = String(consumeResult.packGrants[0]?.displayLabel || consumeResult.packGrants[0]?.label || '');
      try {
        loadingEmbed.setFooter({ text: `Active special: ${drawToken}` });
        loadingEmbed.setColor(0x87CEFA);
        await interaction.editReply({ embeds: [loadingEmbed] }).catch(() => null);
      } catch {}
    }

    if (!consumeResult.success) {
      // Not enough pulls — show the not-enough-pulls embed and exit
      let nextRefillText = 'Refill scheduled';
      if (typeof consumeResult.nextRefillInMs === 'number' && consumeResult.nextRefillInMs > 0) {
        nextRefillText = `<t:${Math.floor((Date.now() + consumeResult.nextRefillInMs) / 1000)}:R>`;
      } else if (consumeResult.nextRefillInMs === 0) {
        nextRefillText = 'Ready';
      }

      // If this was a special attempt, show a light-blue embed and only the special remaining count
      if (consumeLabelKey) {
        const embed = new EmbedBuilder()
          .setTitle('Not enough special pulls available')
          .setColor(0x87CEFA) // light blue
          .addFields(
            { name: 'Special pulls remaining', value: `${consumeResult.remainingSpecial ?? 0}`, inline: true },
            { name: 'Next timed pull', value: nextRefillText, inline: true }
          );

        inFlightInteractions.delete(interaction.id);
        const elapsed = Date.now() - gifShownAt;
        if (elapsed < DEFAULT_GIF_DURATION_MS) await sleep(DEFAULT_GIF_DURATION_MS - elapsed);
        await interaction.editReply({ embeds: [embed], components: [] }).catch(() => null);
        return;
      }

      // Default (non-special) embed (unchanged)
      const embed = new EmbedBuilder()
        .setTitle('Not enough pulls available')
        .setColor(0xFF5555)
        .addFields(
          { name: 'Timed pulls', value: `${consumeResult.remainingTimed ?? 0}`, inline: true },
          { name: 'Event pulls', value: `${consumeResult.remainingEvent ?? 0}`, inline: true },
          { name: 'Next timed pull', value: nextRefillText, inline: true },
        );

      if (consumeResult.reason === 'no_active_special') {
        embed.addFields({ name: 'Special pulls', value: `No active special available`, inline: false });
      } else if (consumeResult.reason === 'no_special_remaining') {
        embed.addFields({ name: 'Special pulls', value: `No special pulls remaining`, inline: false });
      }

      inFlightInteractions.delete(interaction.id);
      const elapsed = Date.now() - gifShownAt;
      if (elapsed < DEFAULT_GIF_DURATION_MS) await sleep(DEFAULT_GIF_DURATION_MS - elapsed);
      await interaction.editReply({ embeds: [embed], components: [] }).catch(() => null);
      return;
    }

    // At this point, pulls have been consumed authoritatively.
    displayGuard.stage('drawing special pack');
    // Draw pack — use drawPackSpecial when drawToken is present, otherwise original drawPack
    // Count the two Judgement draws separately for Candy, even though the
    // awarded cards are displayed as one pack.
    let candyEarned = 0;
    let pack;
    try {
      if (useSpecial) {
        if (!drawPackSpecial || !drawToken) throw new Error('Special draw unavailable');
        pack = await drawPackSpecial(discordUserId, drawToken, { forceSEC: halMagician, rateMultiplier: threadRateMultiplier * halFactor });
      } else {
        pack = await drawPack(discordUserId, null, { forceSEC: halMagician, rateMultiplier: threadRateMultiplier * halFactor });
      }
      pack = halPull.modifyPack(pack, halContext, { forceMagician: halMagician });
      candyEarned = candyForPack(pack);
      if (halTarot?.number === 20) {
        const extra = useSpecial && drawPackSpecial
          ? await drawPackSpecial(discordUserId, drawToken, { forceSEC: false, rateMultiplier: threadRateMultiplier * halFactor })
          : await drawPack(discordUserId, null, { forceSEC: false, rateMultiplier: threadRateMultiplier * halFactor });
        const second = halPull.modifyPack(extra, halContext).slice(0, 8);
        candyEarned += candyForPack(second);
        pack.push(...second);
      }
      const halBooDrop = halTarot?.number === 13 ? null : halEvent.rollBooExtraSlot();
      if (halBooDrop) pack.push(halBooDrop);
      const xmas2Bonus = rollXmas2ExtraSlot({ channelId: interaction.channelId });
      if (xmas2Bonus) pack.push(xmas2Bonus);
      console.debug('[pull] drawPack returned', { drawToken, packLength: Array.isArray(pack) ? pack.length : null });
    } catch (err) {
      console.error('drawPack error after consume:', err);
      // Attempt refund
      try {
        const { doc } = await PullQuota.getUpdatedQuota(discordUserId);
        if (doc) {
          const inc = {};
          if (consumeResult.consumedFromEvent) inc.eventPulls = consumeResult.consumedFromEvent;
          if (consumeResult.consumedFromTimed) inc.pulls = consumeResult.consumedFromTimed;
          
          if (Object.keys(inc).length > 0) {
            await PullQuotaModel.updateOne({ userId: discordUserId }, { $inc: inc }).catch(() => null);
            if (!PullQuotaModel) {
              if (consumeResult.consumedFromEvent) doc.eventPulls = (doc.eventPulls || 0) + consumeResult.consumedFromEvent;
              if (consumeResult.consumedFromTimed) doc.pulls = (doc.pulls || 0) + consumeResult.consumedFromTimed;
              await doc.save().catch(() => null);
            }
          }
        }
        if (consumeResult.consumedFromSpecial) {
          await refundSpecialPulls(discordUserId, consumeResult);
        }
      } catch (refundErr) {
        console.error('refund error after draw failure:', refundErr);
      }

      inFlightInteractions.delete(interaction.id);
      const elapsed = Date.now() - gifShownAt;
      if (elapsed < DEFAULT_GIF_DURATION_MS) await sleep(DEFAULT_GIF_DURATION_MS - elapsed);
      await interaction.editReply({ content: 'An error occurred while drawing the pack. Your pull has been refunded. Please try again.', components: [] }).catch(() => null);
      return;
    }

    displayGuard.stage('saving special pull inventory');
    // Persist cards and increment user's pulls once (user-facing counter)
    const pageItems = [];
    const allNames = [];
    const now = new Date();

    try {
      // Ensure user document exists (upsert minimal doc)
      await User.updateOne({ id: discordUserId }, { $setOnInsert: { id: discordUserId, pulls: 0, cards: [] } }, { upsert: true });

      for (const item of pack) {
        const { rarity, file } = item;
        const base = path.basename(file);
        const ext = path.extname(base);
        const raw = base.slice(0, base.length - ext.length);
        const displayName = raw.replace(/[_-]+/g, ' ').trim();

        // Build a tolerant regex for matching existing card entries
        const key = displayName.replace(/[_\s\-]+/g, ' ').replace(/\s+/g, ' ').trim();
        const nameRegex = new RegExp(`^${escapeRegex(key)}$`, 'i');

        // Try to increment existing array element using a tolerant match on a normalized key
        const incResult = await User.updateOne(
          {
            id: discordUserId,
            cards: {
              $elemMatch: {
                name: { $regex: nameRegex },
                rarity: rarity
              }
            }
          },
          {
            $inc: { "cards.$.count": 1 },
            $set: { "cards.$.lastAcquiredAt": now }
          }
        );

        let currentCount = 1;
        if (incResult && incResult.matchedCount > 0) {
          const readDoc = await User.findOne(
            {
              id: discordUserId,
              cards: {
                $elemMatch: {
                  name: { $regex: nameRegex },
                  rarity: rarity
                }
              }
            },
            { "cards.$": 1 }
          ).lean();

          if (readDoc && Array.isArray(readDoc.cards) && readDoc.cards[0]) {
            currentCount = readDoc.cards[0].count || 1;
          } else {
            const agg = await User.aggregate([
              { $match: { id: discordUserId } },
              { $unwind: "$cards" },
              { $match: { "cards.rarity": rarity, "cards.name": { $regex: nameRegex } } },
              { $group: { _id: null, totalCount: { $sum: "$cards.count" }, lastAcquiredAt: { $max: "$cards.lastAcquiredAt" } } }
            ]);
            currentCount = (agg.length > 0 && agg[0].totalCount) ? agg[0].totalCount : 1;
          }
        } else {
          // No matched element existed; attempt a guarded push (only push if no matching element exists now)
          await User.updateOne(
            {
              id: discordUserId,
              $nor: [{
                cards: {
                  $elemMatch: {
                    name: { $regex: nameRegex },
                    rarity: rarity
                  }
                }
              }]
            },
            {
              $push: {
                cards: { name: displayName, rarity, count: 1, firstAcquiredAt: now, lastAcquiredAt: now }
              }
            }
          );

          // Read back authoritative element (handles race where another request pushed first)
          const readDoc = await User.findOne(
            {
              id: discordUserId,
              cards: {
                $elemMatch: {
                  name: { $regex: nameRegex },
                  rarity: rarity
                }
              }
            },
            { "cards.$": 1 }
          ).lean();

          if (readDoc && Array.isArray(readDoc.cards) && readDoc.cards[0]) {
            currentCount = readDoc.cards[0].count || 1;
          } else {
            const agg = await User.aggregate([
              { $match: { id: discordUserId } },
              { $unwind: "$cards" },
              { $match: { "cards.name": { $regex: nameRegex }, "cards.rarity": rarity } },
              { $group: { _id: null, totalCount: { $sum: "$cards.count" }, lastAcquiredAt: { $max: "$cards.lastAcquiredAt" } } }
            ]);
            currentCount = (agg.length > 0 && agg[0].totalCount) ? agg[0].totalCount : 1;
          }
        }

        const encodedUrl = item.relativeImagePath
          ? `${IMAGE_BASE.replace(/\/$/, '')}/${String(item.relativeImagePath).split('/').map(encodeURIComponent).join('/')}`
          : `${IMAGE_BASE.replace(/\/$/, '')}/${encodeURIComponent(rarity)}/${encodeURIComponent(raw)}${ext || '.png'}`;
        const visiblePrefix = `[${rarity}] - `;
        const titleBody = `${displayName}`;
        const titleCount = ` - #${currentCount}`;
        const titleLine = `${visiblePrefix}${titleBody}`;

        pageItems.push({ rarity, rawName: raw, displayName, titleLine, imageUrl: encodedUrl });
        allNames.push(`${visiblePrefix}[${escapeLinkText(titleBody)}](${encodedUrl})${titleCount}`);
      }
    } catch (err) {
      console.error('atomic update error after consume:', err);

      // Attempt refund because we consumed earlier but failed to persist cards
      try {
        const { doc } = await PullQuota.getUpdatedQuota(discordUserId);
        if (doc) {
          const inc = {};
          if (consumeResult.consumedFromEvent) inc.eventPulls = consumeResult.consumedFromEvent;
          if (consumeResult.consumedFromTimed) inc.pulls = consumeResult.consumedFromTimed;
          
          if (Object.keys(inc).length > 0) {
            await PullQuotaModel.updateOne({ userId: discordUserId }, { $inc: inc }).catch(() => null);
            if (!PullQuotaModel) {
              if (consumeResult.consumedFromEvent) doc.eventPulls = (doc.eventPulls || 0) + consumeResult.consumedFromEvent;
              if (consumeResult.consumedFromTimed) doc.pulls = (doc.pulls || 0) + consumeResult.consumedFromTimed;
              await doc.save().catch(() => null);
            }
          }
        }
        if (consumeResult.consumedFromSpecial) {
          await refundSpecialPulls(discordUserId, consumeResult);
        }
      } catch (refundErr) {
        console.error('refund error after atomic update failure:', refundErr);
      }

      inFlightInteractions.delete(interaction.id);
      const elapsed = Date.now() - gifShownAt;
      if (elapsed < DEFAULT_GIF_DURATION_MS) await sleep(DEFAULT_GIF_DURATION_MS - elapsed);
      await interaction.editReply({ content: 'An error occurred while saving your pull. Your pull has been refunded. Please try again.', components: [] }).catch(() => null);
      return;
    }

    displayGuard.saved(pageItems);
    displayGuard.stage('inventory saved / preparing results');
    // Build description and truncate safely
    let descriptionAll = allNames.join('\n');
    const MAX_DESC = 4096;
    if (descriptionAll.length > MAX_DESC) {
      const truncated = descriptionAll.slice(0, MAX_DESC - 80);
      const lastNl = truncated.lastIndexOf('\n');
      const visible = lastNl > 0 ? truncated.slice(0, lastNl) : truncated;
      const visibleCount = visible.split('\n').filter(Boolean).length;
      const totalCount = allNames.length;
      const omitted = totalCount - visibleCount;
      descriptionAll = `${visible}\n...and ${omitted} more`;
    }

    const elapsedSinceGif = Date.now() - gifShownAt;
    if (elapsedSinceGif < DEFAULT_GIF_DURATION_MS) await sleep(DEFAULT_GIF_DURATION_MS - elapsedSinceGif);

    // If any SEC was pulled, show a special reveal GIF before the result embed
    const hasSEC = pageItems.some(it => String(it.rarity ?? '').toUpperCase() === 'SEC');
    displayGuard.stage('HAL rewards');
    const halBonus = await halEvent.rollPullRewards(discordUserId, candyEarned, { skipBoo: true })
      .catch(err => { console.error('[HAL] special pull rewards failed:', err); return null; });
    if (halMagician) await halEvent.useMagician(discordUserId);
    const booNames = pack.filter(item => item.rarity === 'BOO').map(item => path.parse(item.file).name);
    const xNames = pack.filter(item => item.rarity === '???').map(item => path.parse(item.file).name);
    const trickDrops = booNames.filter(isTrickBoo);
    const notice = halBonus
      ? `\n+${candyEarned} Candy (Balance: ${halBonus.balance})${booNames.length ? ` | BOO extra slot: ${booNames.join(', ')}` : ''}${xNames.length ? ` | ??? special card: ${xNames.join(', ')}` : ''}${trickDrops.length ? `\n🎃 YOU'VE BEEN TRICKED! BanG Dream! guests: ${trickDrops.join(', ')}` : ''}`
      : '';
    descriptionAll += notice;

    // increment user's pulls once (informational user doc counter)
    try {
      await User.updateOne({ id: discordUserId }, { $inc: { pulls: 1 } });
    } catch (e) {
      console.warn('failed to increment user pulls counter (informational):', e);
    }

    // Build embed maker
    function makeEmbed(idx) {
      const it = pageItems[idx];
      const trickReveal = it.rarity === 'BOO' && isTrickBoo(it.displayName)
        ? '🎃 **YOU\'VE BEEN TRICKED!** A BanG Dream! visitor slipped into your BOO pull!\n\n'
        : '';

      // If this pull used a special draw token, show light-blue embed and only special remaining
      if (drawToken) {
        return new EmbedBuilder()
          .setTitle(`Card: ${idx + 1} **[${it.rarity}]** - ${it.displayName}`)
          .setDescription((trickReveal + descriptionAll).slice(0, 4096))
          .setColor(0x87CEFA) // light blue for special pulls
          .addFields(
            { name: 'Special pulls remaining', value: `${consumeResult.remainingSpecial ?? 0}`, inline: true }
          )
          .setImage(it.imageUrl)
          .setURL(it.imageUrl)
          .setFooter({ text: `Card: ${idx + 1} / ${pageItems.length} | Pull by: ${interaction.user.username}` });
      }

      // Default (non-special) embed
      return new EmbedBuilder()
        .setTitle(`Card: ${idx + 1} **[${it.rarity}]** - ${it.displayName}`)
        .setDescription((trickReveal + descriptionAll).slice(0, 4096))
        .setColor(0x00BB88)
        .addFields(
          { name: 'Timed pulls remaining', value: `${consumeResult.remainingTimed}`, inline: true },
          { name: 'Event pulls remaining', value: `${consumeResult.remainingEvent}`, inline: true },
        )
        .setImage(it.imageUrl)
        .setURL(it.imageUrl)
        .setFooter({ text: `Card: ${idx + 1} / ${pageItems.length} | Pull by: ${interaction.user.username}` });
    }

    // Buttons: create fresh instances for enabled/disabled rows
    const prevBtnEnabled = new ButtonBuilder().setCustomId('prev').setLabel('◀ Prev').setStyle(ButtonStyle.Primary).setDisabled(pageItems.length <= 1);
    const nextBtnEnabled = new ButtonBuilder().setCustomId('next').setLabel('Next ▶').setStyle(ButtonStyle.Primary).setDisabled(pageItems.length <= 1);
    const row = new ActionRowBuilder().addComponents(prevBtnEnabled, nextBtnEnabled);

    const prevBtnDisabled = new ButtonBuilder().setCustomId('prev').setLabel('◀ Prev').setStyle(ButtonStyle.Primary).setDisabled(true);
    const nextBtnDisabled = new ButtonBuilder().setCustomId('next').setLabel('Next ▶').setStyle(ButtonStyle.Primary).setDisabled(true);
    const disableRow = new ActionRowBuilder().addComponents(prevBtnDisabled, nextBtnDisabled);

    await showSecReveal(interaction, hasSEC, {
      content: null,
      embeds: [new EmbedBuilder()
        .setTitle('SEC pull results')
        .setDescription(descriptionAll.slice(0, 4000))
        .setColor(0xFFD700)],
      attachments: [], components: [],
    }, DEFAULT_GIF_DURATION_MS, 'special-pull');

    const textResult = {
      content: 'Your cards were saved, but the artwork preview could not be displayed.',
      embeds: [new EmbedBuilder().setTitle('Pull results')
        .setDescription(descriptionAll.slice(0, 4000)).setColor(0x00BB88)],
      components: [], attachments: [],
    };
    displayGuard.stage('final Discord result upload');
    const display = await showSavedPull(
      interaction, { embeds: [makeEmbed(0)], components: [row] }, textResult, 'special-pull'
    );
    const message = display.message;
    if (!display.image) {
      inFlightInteractions.delete(interaction.id);
      return;
    }

    if (!message) {
      inFlightInteractions.delete(interaction.id);
      return;
    }

    if (pageItems.length <= 1) {
      setTimeout(async () => {
        try { await message.edit({ components: [disableRow] }); } catch (e) { /* ignore */ }
      }, Math.min(PAGE_TIMEOUT_MS, 10_000));
      inFlightInteractions.delete(interaction.id);
      return;
    }

    const collector = message.createMessageComponentCollector({ filter: (i) => i.user.id === discordUserId, time: PAGE_TIMEOUT_MS });
    let pageIndex = 0;

    collector.on('collect', async (btnInt) => {
      installLocalImageTransport(btnInt);
      try {
        if (btnInt.customId === 'prev') pageIndex = (pageIndex - 1 + pageItems.length) % pageItems.length;
        else if (btnInt.customId === 'next') pageIndex = (pageIndex + 1) % pageItems.length;
        else return await btnInt.reply({ content: 'Unknown action', ephemeral: true });

        await btnInt.update({ embeds: [makeEmbed(pageIndex)], components: [row] });
      } catch (err) {
        console.error('collector interaction error:', err);
      }
    });

    collector.on('end', async () => {
      try { await message.edit({ components: [disableRow] }); } catch (e) { /* ignore */ }
      inFlightInteractions.delete(interaction.id);
    });
  },
};


