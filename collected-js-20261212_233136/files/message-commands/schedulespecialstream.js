const { nanoid } = require('nanoid');
const StreamEvent = require('../models/StreamEvent');
const streamManager = require('../jobs/streamManager');
const permissions = require('../config/permissions');
const { parseSpecialStreamArgs, resolveSpecialRewardImage } = require('../utils/specialStreamReward');

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const QUEUE_GAP_MS = 5 * 60 * 1000;

function nextMidnightJst(now = new Date()) {
  const jstNow = new Date(now.getTime() + JST_OFFSET_MS);
  return new Date(Date.UTC(jstNow.getUTCFullYear(), jstNow.getUTCMonth(), jstNow.getUTCDate() + 1) - JST_OFFSET_MS);
}


// Extract --delay=N without changing the existing special-reward argument parser.
// The offset is from the next midnight JST, not from command execution time.
function stripManualDelay(content) {
  let delayMinutes = null;
  const sanitized = String(content || '').replace(
    /(^|\s)--delay(?:=(?:"([^"]*)"|'([^']*)'|(\S*))|\s+(\S+))(?=\s|$)/gi,
    (match, before, doubleQuoted, singleQuoted, rawValue, separatedValue) => {
      if (delayMinutes !== null) throw new Error('Specify --delay only once.');
      const raw = doubleQuoted ?? singleQuoted ?? rawValue ?? separatedValue ?? '';
      if (!/^\d+$/.test(raw) || Number(raw) > 1439) {
        throw new Error('--delay must be an integer from 0 to 1439 minutes after midnight JST.');
      }
      delayMinutes = Number(raw);
      return before || ' ';
    }
  );
  return { sanitized, delayMinutes };
}

// An optional Happiness milestone grants the featured reward to all eligible
// contributors, while first place still receives it regardless of contribution.
// This is separate from the established fixed 750-Happiness rule for FES.
function stripManualThreshold(content) {
  let milestoneHappiness = null;
  const sanitized = String(content || '').replace(
    /(^|\s)--threshold(?:=(?:"([^"]*)"|'([^']*)'|(\S*))|\s+(\S+))(?=\s|$)/gi,
    (match, before, doubleQuoted, singleQuoted, rawValue, separatedValue) => {
      if (milestoneHappiness !== null) throw new Error('Specify --threshold only once.');
      const raw = doubleQuoted ?? singleQuoted ?? rawValue ?? separatedValue ?? '';
      if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > 1000000000) {
        throw new Error('--threshold must be an integer from 1 to 1000000000 Happiness.');
      }
      milestoneHappiness = Number(raw);
      return before || ' ';
    }
  );
  return { sanitized, milestoneHappiness };
}

module.exports = {
  name: 'schedulespecialstream',
  description: 'Schedule a custom-reward stream; optional --delay=N and --threshold=N Happiness.',
  async execute(message) {
    try {
      const authorId = String(message?.author?.id || '');
      if (!authorId || !(permissions.allowedStreamSpawners || permissions.allowedBossSpawners || []).includes(authorId)) {
        return message.reply('You do not have permission to use this command.');
      }
      const { sanitized: withoutThreshold, milestoneHappiness } = stripManualThreshold(message.content);
      const { sanitized, delayMinutes } = stripManualDelay(withoutThreshold);
      const { rarity, card, targetInput } = parseSpecialStreamArgs(sanitized);
      const target = streamManager.resolveStreamTarget(targetInput);
      if (!target) throw new Error(`Unknown stream target: ${targetInput}. Add --target="oshi/subunit" if needed.`);
      const reward = resolveSpecialRewardImage(rarity, card);
      if (reward.rarity === 'FES' && milestoneHappiness !== null && milestoneHappiness !== 750) {
        throw new Error('FES rewards have a fixed 750-Happiness milestone. Omit --threshold or use 750.');
      }
      const midnight = nextMidnightJst();
      let spawnAt;
      if (delayMinutes !== null) {
        spawnAt = new Date(midnight.getTime() + delayMinutes * 60 * 1000);
      } else {
        const latest = await StreamEvent.findOne({
          status: 'scheduled', spawnAt: { $gte: midnight, $lt: new Date(midnight.getTime() + DAY_MS) },
        }).sort({ spawnAt: -1 }).lean().exec();
        const latestTime = latest?.spawnAt ? new Date(latest.spawnAt).getTime() : NaN;
        spawnAt = Number.isFinite(latestTime) && latestTime >= midnight.getTime()
          ? new Date(latestTime + QUEUE_GAP_MS) : midnight;
      }
      const endsAt = new Date(spawnAt.getTime() + streamManager.eventDurationMs());
      const event = await StreamEvent.create({
        eventId: nanoid(), oshiId: target.eventOshiId, imageUrl: reward.imageUrl,
        spawnAt, endsAt, status: 'scheduled', happiness: 0, users: [], announceMessageId: null,
        rewardOverrides: {
          firstPlaceRewardRarity: reward.rarity, firstPlaceRewardCardName: reward.card,
          scheduledBy: 'schedulespecialstream', scheduledByUserId: authorId,
          ...(milestoneHappiness !== null && reward.rarity !== 'FES' ? { milestoneHappiness } : {}),
          ...(delayMinutes !== null ? { manualDelayMinutes: delayMinutes } : {}),
        },
        createdAt: new Date(),
      });
      const ts = Math.floor(spawnAt.getTime() / 1000);
      const effectiveMilestone = reward.rarity === 'FES' ? 750 : milestoneHappiness;
      const rewardNotice = effectiveMilestone !== null
        ? `1st place gets **[${reward.rarity}] ${reward.card}** automatically; everyone else contributing **${effectiveMilestone}+ Happiness** also receives it.`
        : `1st place receives **[${reward.rarity}] ${reward.card}**.`;
      return message.reply(`Scheduled special stream **${target.label}** for <t:${ts}:F> (<t:${ts}:R>)${delayMinutes !== null ? ` (manual delay: ${delayMinutes} min after midnight JST)` : ''}. ${rewardNotice} Event: \`${event.eventId}\``);
    } catch (err) {
      console.error('[schedulespecialstream]', err);
      return message.reply(`Cannot schedule special stream: ${err.message}\nUsage: \`!schedulespecialstream Suisei --rarity="ORI" --card="Suisei 002" [--threshold=750] [--delay=5]\``).catch(() => null);
    }
  },
};
