const {
  AttachmentBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');

const config = require('../config.json');
const User = require('../models/User');
const GuessChallenge = require('../models/GuessChallenge');
const HolodoriPersonalGuessDay = require('../models/HolodoriPersonalGuessDay');
const HolodoriGuessAnswerDay = require('../models/HolodoriGuessAnswerDay');
const HOLDO_GUESS = require('../config/holodoriPersonalGuess');
const holo = require('../utils/guessHolodoriClient');
const { cropSquare, expandCrop, upscaleNearest, unsquishCard, clipMp3, hasFfmpeg } = require('../utils/guessAssets');
const { bestMatch } = require('../utils/guessMatcher');
const { generationHint, difficultyHint, difficultyOptions, memberGeneration, lengthHint } = require('../utils/guessSongHints');
const halEvent = require('../utils/halEvent');
const { optimizedInteractionPayload } = require('../utils/localizeInteractionEmbeds');
const { pickHolodoriLoginReward, buildHolodoriImageUrl } = require('../utils/holodoriLoginReward');

const GUESS_PREFIX = '-';
const BUFF_ADMIN_ID = '153551890976735232';
const YANDERE_ROLE_ID = '844054364033384470';
const EXPERT_HINT_ROLE_ID = YANDERE_ROLE_ID;
const YANDERE_DAILY_ANSWER_LIMIT = 10;
// Owner-only buff is independent of the channel where the admin command is sent.
// An outstanding buff targets the next automatic reward challenge in any Guess channel.
let pendingAutomaticBuff = null;
const MODE_TIME_SECONDS = Object.freeze({ jacket: 60, song: 300, holomem: 60 });
const STAGE_SECONDS = Object.freeze({ 1: 1, 2: 3, 3: 5, 4: 8 });
const MAX_MUSIC_STAGE = 4;
const MAX_TEXT_HINTS = 3;
const HINT_COOLDOWN_MS = 2000;
const HINT_UNLOCK_SECONDS = Object.freeze([10, 20, 30]);
const DAILY_REWARD_LIMIT = 2;
const MAX_AUTO_ATTEMPTS_PER_ROUND = 3;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const AUTO_MIN_MINUTES = 60;
const AUTO_MAX_MINUTES = 300;
const IMAGE_BASE = process.env.IMAGE_BASE || config.imageBase || 'http://152.69.195.48/images';
const MODE_LABEL = Object.freeze({ jacket: 'Guess the Jacket', song: 'Guess the Song', holomem: 'Guess the Holomem' });
const PERSONAL_MODES = Object.freeze(Object.keys(HOLDO_GUESS.modeHigherTierMultipliers));
const PERSONAL_VARIANT_LABEL = Object.freeze({
  bw: 'Black & White Jacket',
  '30px': '30px Jacket',
  bw30px: 'Black & White 30px Jacket',
});

const activeRounds = new Map();
// One personal round per user (other users in the channel are unaffected).
const activePersonalRounds = new Map();
const PERSONAL_SECONDS = 60;
const PERSONAL_DAILY_SUMMONS = 2;
const BONUS_CONFIRM_MS = 30_000;
const UNLIMITED_PERSONAL_USERS = new Set(HOLDO_GUESS.unlimitedUserIds.map(String));
// Snapshot the specific privileged role at personal-round creation. Discord.js
// exposes either a GuildMember role cache or raw API member role IDs.
function hasExpertHintRole(member) {
  const roles = member?.roles;
  return Array.isArray(roles)
    ? roles.includes(EXPERT_HINT_ROLE_ID)
    : Boolean(roles?.cache?.has(EXPERT_HINT_ROLE_ID));
}

function jacketDifficultyHint(round, song) {
  if (round.kind !== 'personal' || !round.forceExpertHint) return difficultyHint(song);
  const expert = difficultyOptions(song).find(d => d.type.toLowerCase() === 'expert');
  return expert ? `**Expert Lv ${expert.level}**` : 'Expert chart difficulty metadata is not available for this song.';
}

function hasUnlimitedPersonalGuesses(userId) {
  return UNLIMITED_PERSONAL_USERS.has(String(userId));
}
let managerClient = null;
let timeoutInterval = null;
let autoTimer = null;
let nextAutoAt = null;
let started = false;

// Gameplay uses a monotonic clock. Wall-clock timestamps are only for DB/logs.
function roundDurationSeconds(round) {
  return round.kind === 'personal' ? PERSONAL_SECONDS
    : round.kind === 'manual' ? (MODE_TIME_SECONDS[round.mode] || 60) : null;
}

function elapsedRoundMs(round) {
  return Math.max(0, Number.isFinite(round.clockStartedAt)
    ? performance.now() - round.clockStartedAt : Date.now() - round.startedAt);
}

function remainingRoundMs(round) {
  const seconds = roundDurationSeconds(round);
  return seconds === null ? Infinity : Math.max(0, seconds * 1000 - elapsedRoundMs(round));
}

function roundExpired(round) {
  return remainingRoundMs(round) <= 0;
}

function roundIsActive(round) {
  return round.kind === 'personal'
    ? activePersonalRounds.get(String(round.starterId)) === round
    : activeRounds.get(String(round.channelId)) === round;
}

function timeReply(round) {
  if (round.kind === 'auto') return 'This reward challenge has no time limit.';
  const seconds = Math.ceil(remainingRoundMs(round) / 1000);
  if (!seconds) return 'Time is up.';
  const label = round.kind === 'personal' ? 'Your personal guess' : 'This guess';
  if (Number.isFinite(round.discordDeadlineSeconds)) {
    return `${label} ends <t:${round.discordDeadlineSeconds}:R>.`;
  }
  return `${label} has **${seconds} ${seconds === 1 ? 'second' : 'seconds'} remaining.**`;
}

function timerField(round, finalState = null) {
  if (finalState) return { name: 'Timer', value: finalState };
  if (Number.isFinite(round.discordDeadlineSeconds)) {
    return { name: 'Time remaining', value: `Ends <t:${round.discordDeadlineSeconds}:R>` };
  }
  return { name: 'Time remaining', value: `**${roundDurationSeconds(round)} seconds** at start. Use \`-time\` for the exact countdown.` };
}

function startRoundClock(round, message, editMessage = null) {
  const wallNow = Date.now();
  const monoNow = performance.now();
  round.timerMessage = message;
  round.editTimerMessage = editMessage || (message?.edit ? payload => message.edit(payload) : null);
  // For deferred interactions the original message may be a loading placeholder.
  // Anchor to the edit that publishes the actual challenge, or use receipt time
  // if Discord does not provide an edit timestamp. Never use the placeholder.
  const publishedAt = editMessage ? message?.editedTimestamp : message?.createdTimestamp;
  const validPublication = Number.isFinite(publishedAt) && publishedAt > 0;
  const start = validPublication ? Math.min(publishedAt, wallNow) : wallNow;
  const publicationAgeMs = wallNow - start;
  round.startedAt = start;
  // Convert the publication instant to the monotonic clock once. Later wall
  // clock changes cannot move gameplay deadlines or hint unlocks.
  round.clockStartedAt = monoNow - publicationAgeMs;
  const duration = roundDurationSeconds(round);
  if (duration !== null) {
    // Discord timestamps only support whole seconds. Nearest-second rounding
    // keeps the display within 0.5s of the exact deadline before client latency.
    round.discordDeadlineSeconds = Math.round((start + duration * 1000) / 1000);
    console.log(`[guess-debug] CLOCK START | kind=${round.kind} | mode=${round.mode} | publicationToReceiptMs=${validPublication ? wallNow - publishedAt : 'unavailable'} | durationMs=${duration * 1000} | discordDeadlineSeconds=${round.discordDeadlineSeconds}`);
  }
}

// Only two edits per timed round: publish the native timestamp, then close it.
// Serialize them so a slow initial edit cannot overwrite the final state.
function editCountdown(round, finalState = null) {
  if (!round.editTimerMessage || !round.timerEmbed || roundDurationSeconds(round) === null) return;
  if (round.countdownClosed) return;
  if (finalState) round.countdownClosed = true;
  else {
    if (round.countdownPublished || !Number.isFinite(round.discordDeadlineSeconds)) return;
    round.countdownPublished = true;
  }
  round.countdownEdit = Promise.resolve(round.countdownEdit).catch(() => {}).then(async () => {
    if (!finalState && (!roundIsActive(round) || round.countdownClosed)) return;
    const embed = new EmbedBuilder(round.timerEmbed.toJSON()).setFields(timerField(round, finalState));
    // Edit only the embed; keep the original image/audio attachments intact.
    await round.editTimerMessage({ embeds: [embed], allowedMentions: { parse: [] } });
  }).catch(err => console.warn('[guess] countdown edit failed:', err.message));
}

function closeCountdown(round, reason) {
  const text = reason === 'timeout' ? '**Time up**'
    : reason === 'correct' ? '**Challenge solved**' : '**Challenge ended**';
  editCountdown(round, text);
}

function randomChoice(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function shuffle(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function releasedSongs(data) {
  const now = Date.now();
  return (data.songs || []).filter(s =>
    s && s.id !== 'm9999' && (!s.startTime || Number(s.startTime) <= now)
  );
}

function expertLevel(song) {
  const d = (song?.difficulties || []).find(x => String(x.type || '').toLowerCase() === 'expert');
  return d?.level ?? null;
}

function modeTitle(mode) {
  return MODE_LABEL[mode] || 'Guess Challenge';
}

function controlLine() {
  return 'Use `-your guess` to guess, `-hint` for a hint, `-end` to give up, or `-time` for time left.';
}

function manualTip(mode) {
  return mode === 'song'
    ? '\n-# Use `-hint` to provide more of the song, or `-time` for time left!'
    : '\n-# Use `-hint` for a hint, `-end` to give up, or `-time` for time left!';
}

function modePrompt(mode) {
  if (mode === 'jacket') return 'Which song is this cropped jacket from?';
  if (mode === 'song') return 'Guess the song from this short audio clip.';
  return 'Guess the holomem from this cropped card art.';
}

async function buildRound(mode, kind, starterId = null, { variant = null } = {}) {
  if (!['jacket', 'song', 'holomem'].includes(mode)) throw new Error(`Unknown guess mode: ${mode}`);
  const data = await holo.getData();
  const base = {
    roundId: crypto.randomUUID(),
    kind,
    mode,
    answerId: null,
    answerName: null,
    revealUrl: null,
    starterId,
    startedAt: Date.now(),
    createdAt: Date.now(),
    guessers: new Set(),
    attempts: new Map(),
    hintStage: 0,
    lastHintAt: 0,
    resolving: false,
    buffGuess: false,
    buffGuessSigned: false,
    channelId: null,
    guildId: null,
    messageId: null,
    media: null,
    mediaName: null,
    meta: {},
  };

  if (mode === 'jacket' || mode === 'song') {
    const songs = shuffle(releasedSongs(data).filter(s => s?.title));
    for (const song of songs.slice(0, 12)) {
      try {
        if (mode === 'jacket') {
          if (!song.jacket) continue;
          const raw = await holo.fetchAsset(song.jacket);
          // Only personal Jacket challenges may request visual variants.
          const visual = kind === 'personal' ? HOLDO_GUESS.imageModes[variant] : null;
          const cropSize = visual ? visual.cropSize : 250;
          const region = {};
          const cropped = await cropSquare(raw, {
            region,
            size: cropSize,
            grayscale: Boolean(visual?.grayscale),
          });
          const crop = visual?.displaySize
            ? await upscaleNearest(cropped, visual.displaySize)
            : cropped;
          return {
            ...base,
            answerId: String(song.id),
            answerName: String(song.title),
            revealUrl: holo.imageUrl(song.jacket),
            media: crop,
            mediaName: variant === 'bw' ? 'jacket-bw.png' : variant === '30px' ? 'jacket-30px.png' : variant === 'bw30px' ? 'jacket-bw-30px.png' : 'jacket.png',
            meta: { expertLevel: expertLevel(song), song },
          };
        }

        if (!hasFfmpeg()) throw new Error('ffmpeg is required for Guess the Song.');
        const length = Number(song.length || 40);
        if (length < 26) continue;
        const audioFull = await holo.fetchSongAudio(song.id);
        const maxStart = Math.max(5, length - 20);
        const window = 5 + Math.random() * Math.max(0, maxStart - 5);

        // Rewarded/random Song challenges cannot use hints or give up, so give
        // them a slightly more generous opening clip. Manual practice rounds
        // keep the original 1-second start and can reveal 3/5/8s with hints.
        const initialClipSeconds = kind !== 'manual' ? 2 : STAGE_SECONDS[1];
        const audioClip = await clipMp3(audioFull, window, initialClipSeconds);
        return {
          ...base,
          answerId: String(song.id),
          answerName: String(song.title),
          revealUrl: holo.imageUrl(song.jacket),
          media: audioClip,
          mediaName: 'clip.mp3',
          meta: { audioFull, window, musicStage: 1, expertLevel: expertLevel(song) },
        };
      } catch (err) {
        console.warn(`[guess] skipped ${mode} candidate ${song?.id}:`, err.message);
      }
    }
    throw new Error(`Could not build a ${mode} round from the available song assets.`);
  }

  const cards = shuffle((data.cards || []).filter(c => c?.image && Number(c?.rarity || 0) >= 3));
  for (const card of cards.slice(0, 16)) {
    try {
      const raw = await holo.fetchAsset(card.image);
      const unsquished = await unsquishCard(raw, 16 / 9);
      const region = {};
      const crop = await cropSquare(unsquished, { size: 250, region });
      const member = (data.holomems || []).find(h => String(h.id) === String(card.characterId));
      const group = holo.findGroupForCharacter(card.characterId, data);
      return {
        ...base,
        answerId: String(card.characterId || card.character),
        answerName: String(card.character || member?.name || card.characterId),
        revealUrl: holo.imageUrl(card.thumb || card.image),
        media: crop,
        mediaName: 'holomem.png',
        meta: {
          ...(kind !== 'auto' ? { hintSource: unsquished, hintRegion: region } : {}),
          cardName: card.name || null,
          rarity: Number(card.rarity || 0),
          attribute: card.attributeName || null,
          group: card.group?.name || group?.name || null,
        },
      };
    } catch (err) {
      console.warn(`[guess] skipped holomem candidate ${card?.id}:`, err.message);
    }
  }
  throw new Error('Could not build a holomem round from the available card assets.');
}

function challengePayload(round) {
  const manual = round.kind === 'manual';
  const personal = round.kind === 'personal';
  const timeout = personal ? PERSONAL_SECONDS : MODE_TIME_SECONDS[round.mode];
  const description = personal
    ? `${modePrompt(round.mode)}\n\n**Only <@${round.starterId}> may answer.** You have **60 seconds** and unlimited guesses.\nWrong answers lower the maximum reward: **1 wrong:** no signed 5★; **2 wrong:** no 5★; **3+ wrong:** only 3★.\nUse \`-your guess\` to answer, \`-hint\` for a hint, \`-time\` for time left, or \`-end\` to forfeit.\nHints unlock after **10, 20 and 30 seconds**.`
    : manual
    ? `${modePrompt(round.mode)} You have \`${timeout}\` seconds.\n\n${controlLine()}\n-# You can give up after the normal give-up gate. Hints unlock after 10, 20 and 30 seconds.`
    : `${modePrompt(round.mode)}\n\nUse \`-your guess\` to answer. **First correct answer wins a random HOLODORI card.**\n-# This reward challenge has no time limit.`;

  const personalTitle = PERSONAL_VARIANT_LABEL[round.requestedMode] || modeTitle(round.mode);
  const embed = new EmbedBuilder()
    .setTitle(personal ? `${personalTitle} — Personal Challenge` : manual ? modeTitle(round.mode) : `🎲 ${modeTitle(round.mode)} — Reward Challenge`)
    .setDescription(description)
    .setColor(manual ? 0x5ab3f4 : 0xf4c542)
    .setTimestamp();

  const files = [];
  if (round.media) {
    files.push(new AttachmentBuilder(round.media, { name: round.mediaName }));
    if (round.mode !== 'song') embed.setImage(`attachment://${round.mediaName}`);
  }
  if (roundDurationSeconds(round) !== null) {
    embed.addFields(timerField(round));
    round.timerEmbed = embed;
  }
  return { embeds: [embed], files, allowedMentions: { parse: [] } };
}

async function sendManual(interaction, mode) {
  const channelId = interaction.channelId;
  if (!channelId || !interaction.channel?.isTextBased?.()) {
    await interaction.reply({ content: 'Guessing can only be started in a text channel.', ephemeral: true });
    return { success: false, reason: 'BAD_CHANNEL' };
  }
  if (activeRounds.has(channelId)) {
    await interaction.reply({ content: 'A guessing game is already happening here!', ephemeral: true });
    return { success: false, reason: 'ACTIVE_CHANNEL' };
  }

  await interaction.deferReply();
  try {
    const round = await buildRound(mode, 'manual', interaction.user.id);
    round.channelId = channelId;
    round.guildId = interaction.guildId;
    const msg = await interaction.editReply(challengePayload(round));
    round.messageId = msg?.id || null;
    startRoundClock(round, msg, payload => interaction.editReply(payload));
    // Practice/manual rounds cannot consume a reward-challenge buff.
    activeRounds.set(channelId, round);
    editCountdown(round);
    return { success: true, round };
  } catch (err) {
    console.error('[guess] manual start failed:', err);
    await interaction.editReply({ content: `Couldn't start that round: ${err.message}`, embeds: [], files: [] });
    return { success: false, reason: 'BUILD_FAILED', error: err };
  }
}

function jstDayKey(now = new Date()) {
  return new Date(now.getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

async function refundPersonalGuessAttempt(userId, dayJST, charged) {
  if (charged === 'bonus') {
    await User.updateOne({ id: String(userId) }, { $inc: { holodoriBonusGuesses: 1 } }).exec();
  } else if (charged === 'normal') {
    await HolodoriPersonalGuessDay.updateOne({ userId: String(userId), dayJST },
      { $inc: { summons: -1 } }).exec();
  }
}

// Ask before spending a bonus summon. Nothing is charged unless the player
// presses the confirm button, so cancelling or ignoring the prompt is free.
async function confirmBonusSummon(interaction, userId, storedBonus, capReached) {
  const uid = crypto.randomBytes(6).toString('hex');
  const yes = `hbonus:yes:${uid}:${userId}`;
  const no = `hbonus:no:${uid}:${userId}`;
  const reason = capReached
    ? `You already received ${DAILY_REWARD_LIMIT} Guess Challenge rewards today, so your ordinary summons are locked until midnight JST.`
    : 'You have used your ordinary summons for today.';
  const reply = await interaction.editReply({
    content: `<@${userId}> ⚠️ **You are about to use a bonus Guess summon. Are you sure?**\n${reason}\n` +
      `Bonus summons available: **${storedBonus}**. It is used up even if you fail.`,
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(yes).setLabel('Use bonus summon').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(no).setLabel('Cancel').setStyle(ButtonStyle.Secondary)
    )],
    allowedMentions: { parse: [] },
  });

  let button;
  try {
    button = await reply.awaitMessageComponent({
      filter: i => {
        if (i.customId !== yes && i.customId !== no) return false;
        if (String(i.user.id) === userId) return true;
        i.reply({ content: 'This confirmation belongs to another player.', ephemeral: true }).catch(() => {});
        return false;
      },
      time: BONUS_CONFIRM_MS,
    });
  } catch {
    await interaction.editReply({ content: 'Confirmation expired. Your bonus Guess summon was not used.', components: [] }).catch(() => {});
    return false;
  }
  if (button.customId === no) {
    await button.update({ content: 'Cancelled. Your bonus Guess summon was not used.', components: [] });
    return false;
  }
  await button.update({ content: 'Starting your personal guess...', components: [] });
  return true;
}

async function startPersonalGuess(interaction, mode = 'random') {
  const userId = String(interaction.user.id);
  const unlimited = hasUnlimitedPersonalGuesses(userId);
  if (!interaction.guildId || !interaction.channel?.isTextBased?.()) {
    await interaction.reply({ content: 'Start personal guesses in a server text channel.', ephemeral: true });
    return { success: false, reason: 'BAD_CHANNEL' };
  }
  if (activePersonalRounds.has(userId)) {
    await interaction.reply({ content: 'Finish your existing personal guess first.', ephemeral: true });
    return { success: false, reason: 'ALREADY_ACTIVE' };
  }

  await interaction.deferReply();
  let dayJST = null;
  let charged = null; // 'normal' or 'bonus'
  try {
    const awarded = unlimited ? 0 : await getDailyRewardCount(userId);
    // Bonus summons are purchased/awarded separately from the daily 2-summon
    // allowance and remain usable even if the 2-reward daily cap was reached.
    const storedBonus = unlimited ? 0 : Number((await User.findOne({ id: userId })
      .select('holodoriBonusGuesses').lean().exec())?.holodoriBonusGuesses || 0);
    if (!unlimited && awarded >= DAILY_REWARD_LIMIT && storedBonus <= 0) {
      await interaction.editReply(`You already received ${DAILY_REWARD_LIMIT} Guess Challenge rewards today (JST), and have no bonus Guess summons.`);
      return { success: false, reason: 'REWARD_CAP' };
    }
    let bonusConfirmed = false;
    if (!unlimited && storedBonus > 0) {
      const capReached = awarded >= DAILY_REWARD_LIMIT;
      const today = capReached ? null : await HolodoriPersonalGuessDay
        .findOne({ userId, dayJST: jstDayKey() }).select('summons').lean().exec();
      if (capReached || Number(today?.summons || 0) >= PERSONAL_DAILY_SUMMONS) {
        if (!await confirmBonusSummon(interaction, userId, storedBonus, capReached)) {
          return { success: false, reason: 'BONUS_NOT_CONFIRMED' };
        }
        bonusConfirmed = true;
      }
    }
    const requestedMode = PERSONAL_MODES.includes(mode) ? mode : 'random';
    // BW and 30px are jacket-based visual variations. They use the exact
    // same song answer-matcher as normal Jacket challenges.
    const variant = ['bw', '30px', 'bw30px'].includes(requestedMode) ? requestedMode : null;
    const choice = variant ? 'jacket' : ['jacket', 'song', 'holomem'].includes(requestedMode)
      ? requestedMode : randomChoice(['jacket', 'song', 'holomem']);
    const round = await buildRound(choice, 'personal', userId, { variant });
    // Store what the player actually selected. Random must keep 1.0x odds
    // even when the drawn challenge happens to be Jacket.
    round.requestedMode = requestedMode;
    round.forceExpertHint = choice === 'jacket' && hasExpertHintRole(interaction.member);
    dayJST = jstDayKey();
    let usage = null;
    if (!unlimited) {
      // Spend the ordinary daily allowance first, except when the daily reward
      // cap has already been reached. Extra summons are held on the User record.
      if (awarded < DAILY_REWARD_LIMIT) {
        await HolodoriPersonalGuessDay.init();
        await HolodoriPersonalGuessDay.updateOne(
          { userId, dayJST }, { $setOnInsert: { userId, dayJST, summons: 0 } }, { upsert: true }
        ).exec();
        usage = await HolodoriPersonalGuessDay.findOneAndUpdate(
          { userId, dayJST, summons: { $lt: PERSONAL_DAILY_SUMMONS } },
          { $inc: { summons: 1 } }, { new: true }
        ).lean().exec();
        if (usage) charged = 'normal';
      }
      // Never spend a bonus summon the player has not agreed to use.
      if (!charged && bonusConfirmed) {
        const spent = await User.findOneAndUpdate(
          { id: userId, holodoriBonusGuesses: { $gt: 0 } },
          { $inc: { holodoriBonusGuesses: -1 } },
          { new: true }
        ).select('holodoriBonusGuesses').lean().exec();
        if (spent) charged = 'bonus';
      }
      if (!charged) {
        await interaction.editReply({
          content: storedBonus > 0 && !bonusConfirmed
            ? 'Your ordinary summons for today have just run out. Nothing was used. Run the command again to use a bonus Guess summon.'
            : 'You have used your ordinary personal guesses for today and have no bonus Guess summons left.',
          components: [],
        });
        return { success: false, reason: 'DAILY_LIMIT' };
      }
    }
    // Avoid two active sessions if another interaction started while assets loaded.
    if (activePersonalRounds.has(userId)) {
      if (charged) {
        await refundPersonalGuessAttempt(userId, dayJST, charged);
        charged = null;
      }
      await interaction.editReply('You already have a personal guess active.');
      return { success: false, reason: 'ALREADY_ACTIVE' };
    }
    round.channelId = String(interaction.channelId);
    round.guildId = String(interaction.guildId);
    // Clear the confirmation text if there was one.
    const msg = await interaction.editReply({ content: null, components: [], ...challengePayload(round) });
    startRoundClock(round, msg, payload => interaction.editReply(payload));
    round.messageId = msg?.id || null;
    activePersonalRounds.set(userId, round);
    editCountdown(round);
    console.log(`[guess] personal ${round.mode} challenge started for ${userId} in ${round.channelId} (${unlimited ? 'unlimited' : charged === 'bonus' ? 'bonus summon' : `${usage.summons}/${PERSONAL_DAILY_SUMMONS}`})`);
    // Server console only: mirror the debug answer shown for automatic reward guesses.
    console.log(`[guess-debug] ANSWER: ${round.answerName} (${round.answerId}) | mode=${round.mode} | channel=${round.channelId}${variant ? ` | selected=${variant}` : ''}`);
    return { success: true, round, summons: usage?.summons ?? null };
  } catch (err) {
    console.error('[guess] personal summon failed:', err);
    if (charged && dayJST) {
      await refundPersonalGuessAttempt(userId, dayJST, charged).catch(e => console.error('[guess] summon refund failed:', e));
    }
    await interaction.editReply({ content: 'Could not summon a personal guess. Your attempt was refunded if charged.', embeds: [], files: [], components: [] }).catch(() => {});
    return { success: false, reason: 'FAILED', error: err };
  }
}

async function completePersonalRound(round, channel, reason, winnerMessage = null) {
  if (!round || activePersonalRounds.get(String(round.starterId)) !== round) return;
  activePersonalRounds.delete(String(round.starterId));
  round.resolving = true;
  closeCountdown(round, reason);
  if (reason === 'timeout') {
    const deadline = round.startedAt + PERSONAL_SECONDS * 1000;
    const last = round.lastAnswerAttempt;
    const lastGuess = last ? JSON.stringify(last.text) : '(none)';
    const createdDelta = last ? `${last.createdAt - deadline}ms` : 'n/a';
    const handledDelta = last ? `${last.handledAt - deadline}ms` : 'n/a';
    console.log(`[guess-debug] PERSONAL TIMEOUT | user=${round.starterId} | mode=${round.mode} | channel=${round.channelId} | answer=${JSON.stringify(round.answerName)} (${round.answerId}) | wrongs=${Number(round.personalWrongs || 0)} | lastGuess=${lastGuess} | lastGuessCreatedVsDeadline=${createdDelta} | lastGuessHandledVsDeadline=${handledDelta} | timeoutLoggedVsDeadline=${Date.now() - deadline}ms | elapsedMonotonicMs=${Math.round(elapsedRoundMs(round))} | lastGuessRemainingMs=${last ? Math.round(last.remainingMs) : 'n/a'}`);
  }
  let reward = null;
  let rewardError = null;
  if (reason === 'correct') {
    try {
      // Respect the same HAL tarot no-reward state as automatic guesses.
      const halDeath = (await halEvent.getEffect(round.starterId))?.number === 13;
      if (!halDeath) {
        const highTierMultiplier = HOLDO_GUESS.modeHigherTierMultipliers[round.requestedMode] ?? 1;
        reward = pickHolodoriLoginReward(round.starterId, Math.random, { highTierMultiplier, personalWrongGuesses: round.personalWrongs || 0 });
        await addHolodoriReward(round.starterId, reward);
        await GuessChallenge.create({
          challengeId: round.roundId, channelId: round.channelId,
          guildId: round.guildId, messageId: round.messageId,
          mode: round.mode, answerId: round.answerId, answerName: round.answerName,
          revealUrl: round.revealUrl, active: false,
          spawnedAt: new Date(round.startedAt), resolvedAt: new Date(),
          winnerId: String(round.starterId),
          reward: { rarity: reward.rarity, name: reward.name, signed: Boolean(reward.signed) },
        });
      }
    } catch (err) {
      rewardError = err;
      console.error('[guess] personal reward failed:', err);
    }
  }
  const titles = { correct: 'Correct!', attempts: 'Personal Guess Failed', timeout: 'Time Up', ended: 'Personal Guess Ended' };
  const line = reward
    ? `\n\nReward: **${reward.signed ? 'SIGNED ' : ''}${reward.rarity} ${reward.name}**`
    : rewardError ? '\n\nReward could not be completed; an admin should check the logs.' : '';
  const description = reason === 'correct'
    ? `<@${round.starterId}> guessed **${round.answerName}** correctly!${line}`
    : `The answer was **${round.answerName}**. No reward. The summon was used.`;
  const embed = revealEmbed(round, {
    title: titles[reason] || 'Personal Guess Ended', description,
    color: reason === 'correct' ? 0x57f287 : 0xed4245, reward,
  });
  if (!winnerMessage && !channel && managerClient) channel = await resolveTextChannel(managerClient, round.channelId);
  const responder = winnerMessage || channel;
  const send = winnerMessage ? responder.reply.bind(responder) : responder?.send?.bind(responder);
  if (send) await send(await optimizedInteractionPayload({ embeds: [embed], allowedMentions: { parse: [] } })).catch(() => {});
}

// Reserve one shared use atomically. The built-in unique _id prevents
// competing requests from creating separate counters for the same day.
async function reserveYandereAnswer(day) {
  try {
    await HolodoriGuessAnswerDay.updateOne(
      { _id: day }, { $setOnInsert: { used: 0 } }, { upsert: true }
    ).exec();
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }
  return HolodoriGuessAnswerDay.findOneAndUpdate(
    { _id: day, used: { $lt: YANDERE_DAILY_ANSWER_LIMIT } },
    { $inc: { used: 1 } }, { new: true }
  ).lean().exec();
}

async function revealYandereGuessAnswer(message) {
  if (!message?.guildId || message.author?.bot || !hasExpertHintRole(message.member)) return;
  const reply = content => message.reply({ content, allowedMentions: { parse: [] } });
  const userId = String(message.author.id);
  const round = activePersonalRounds.get(userId);
  if (!round || String(round.channelId) !== String(message.channelId || message.channel?.id) ||
      String(round.guildId) !== String(message.guildId) || round.resolving || roundExpired(round)) {
    return reply('You need an active personal Guess in this channel to use `!guessanswer`.');
  }
  if (round.yandereAnswerPending) return reply('An answer request is already being processed.');
  round.yandereAnswerPending = true;
  const day = jstDayKey();
  let reserved = false;
  let delivered = false;
  try {
    const usage = await reserveYandereAnswer(day);
    if (!usage) return await reply('All **10/10** shared Yandere answers have been used today. Resets at midnight JST.');
    reserved = true;
    // The round can end while the database request is pending. Never reveal
    // an expired or replaced round, and release the reserved use in that case.
    if (!roundIsActive(round) || round.resolving || roundExpired(round)) {
      return await reply('Your personal Guess has already ended. No answer use was consumed.');
    }
    const remaining = Math.max(0, YANDERE_DAILY_ANSWER_LIMIT - usage.used);
    const answer = String(round.answerName).replace(/([\\`*_~|])/g, '\\$1');
    await reply(`**Guess Answer:** ${answer}\n\n**Yandere answers remaining today:** ${remaining}/${YANDERE_DAILY_ANSWER_LIMIT}`);
    delivered = true;
  } catch (err) {
    console.error('[guess] Yandere answer request failed:', err);
    await reply('Could not reveal the answer. Please try again.').catch(() => {});
  } finally {
    if (reserved && !delivered) {
      await HolodoriGuessAnswerDay.updateOne(
        { _id: day, used: { $gt: 0 } }, { $inc: { used: -1 } }
      ).exec().catch(err => console.error('[guess] Yandere answer refund failed:', err));
    }
    round.yandereAnswerPending = false;
  }
}

async function handlePersonalMessage(message, round, content) {
  if (round.resolving) return;
  const command = content.toLowerCase().replace(/\s+/g, '');
  if (!['hint', 'time', 'end'].includes(command)) {
    // Keep only the latest submitted answer for timeout diagnostics.
    // Discord's creation time and the handler's time distinguish a late
    // submission from a timely message that the bot processed too late.
    const handledAt = Date.now();
    round.lastAnswerAttempt = {
      text: content,
      createdAt: Number(message.createdTimestamp) || handledAt,
      handledAt,
      remainingMs: remainingRoundMs(round),
    };
  }
  if (roundExpired(round)) {
    await completePersonalRound(round, message.channel, 'timeout');
    return;
  }
  if (command === 'time') {
    await message.reply({ content: timeReply(round), allowedMentions: { parse: [] } });
    return;
  }
  if (command === 'hint') {
    try {
      const hint = await hintForRound(round);
      // A song hint requires an audio conversion. The round might end while
      // that is running; never send a hint after it has closed or timed out.
      if (activePersonalRounds.get(String(round.starterId)) !== round || round.resolving) return;
      if (roundExpired(round)) {
        await completePersonalRound(round, message.channel, 'timeout');
        return;
      }
      await message.reply({ ...hint, allowedMentions: { parse: [] } });
    } catch (err) {
      if (roundIsActive(round) && !roundExpired(round)) await message.reply({ content: `Couldn't generate the hint: ${err.message}`, allowedMentions: { parse: [] } }).catch(() => {});
    }
    return;
  }
  if (command === 'end') {
    await completePersonalRound(round, message.channel, 'ended', message);
    return;
  }
  round.resolving = true;
  try {
    const data = await holo.getData();
    if (!roundIsActive(round)) return;
    const collection = round.mode === 'holomem' ? data.holomems : data.songs;
    const hit = round.mode === 'holomem'
      ? bestMatch(content, collection || [], h => [h.name, h.shortName, h.id], 80)
      : bestMatch(content, collection || [], s => [s.title, s.id], 80);
    if (hit && String(hit.item.id) === String(round.answerId)) {
      await completePersonalRound(round, message.channel, 'correct', message);
      return;
    }
    round.personalWrongs = Number(round.personalWrongs || 0) + 1;
    if (roundExpired(round)) {
      await completePersonalRound(round, message.channel, 'timeout');
      return;
    }
    const wrongs = round.personalWrongs;
    const limitNotice = wrongs === 1
      ? 'Signed 5★ rewards are no longer possible.'
      : wrongs === 2
        ? 'All 5★ rewards are no longer possible.'
        : 'Only 3★ rewards remain.';
    const label = hit && (round.mode === 'holomem'
      ? hit.item.name || hit.item.shortName || hit.item.id
      : hit.item.title || hit.item.id);
    const escapedLabel = label ? String(label).replace(/([\\`*_~|])/g, '\\$1') : null;
    const feedback = escapedLabel
      ? `${round.mode === 'holomem' ? 'The holomem' : 'The song'} was not **${escapedLabel}**.`
      : `Couldn't find a ${round.mode === 'holomem' ? 'holomem' : 'song'} matching your guess.`;
    await message.reply({
      content: `${feedback} (Incorrect **${wrongs}**)\n${limitNotice} You can keep guessing until time runs out.`,
      allowedMentions: { parse: [] },
    }).catch(() => {});
  } catch (err) {
    console.error('[guess] personal answer failed:', err);
    await message.reply({ content: 'Could not check that answer. Please try again.', allowedMentions: { parse: [] } }).catch(() => {});
  } finally {
    if (roundIsActive(round)) {
      round.resolving = false;
      if (roundExpired(round)) await completePersonalRound(round, message.channel, 'timeout');
    }
  }
}

function autoChannelIds() {
  return Array.isArray(config.guessChannelIds)
    ? config.guessChannelIds.map(String).filter(Boolean)
    : [];
}

async function resolveTextChannel(client, channelId) {
  const channel = await client.channels.fetch(String(channelId)).catch(() => null);
  return channel && channel.isTextBased?.() ? channel : null;
}

function hasActiveAutomatic() {
  for (const r of activeRounds.values()) if (r.kind === 'auto') return true;
  return false;
}

async function chooseAutomaticChannel(client, requestedChannelId = null) {
  if (requestedChannelId) {
    const channel = await resolveTextChannel(client, requestedChannelId);
    if (!channel) return null;
    if (activeRounds.has(String(channel.id))) return null;
    return channel;
  }

  const ids = shuffle(autoChannelIds());
  for (const id of ids) {
    if (activeRounds.has(id)) continue;
    const channel = await resolveTextChannel(client, id);
    if (channel) return channel;
  }
  return null;
}

async function announceAutomatic(client, channel, challengeMessage, mode) {
  const id = String(config.HolodoriChannelID || '').trim();
  if (!id) return;
  const announcement = await resolveTextChannel(client, id);
  if (!announcement) return;
  const guildId = challengeMessage.guildId || channel.guildId;
  const url = `https://discord.com/channels/${guildId}/${channel.id}/${challengeMessage.id}`;
  await announcement.send({
    content: `🎲 **A Guess Challenge has started!**\n**${modeTitle(mode)}** is waiting in <#${channel.id}>. First correct answer wins a random HOLODORI card.\n[Jump to challenge](${url})`,
    allowedMentions: { parse: [] },
  }).catch(err => console.warn('[guess] announcement failed:', err.message));
}

async function spawnAutomatic(client, { mode = null, channelId = null, forced = false, announce = true } = {}) {
  if (hasActiveAutomatic()) {
    return { success: false, reason: 'ACTIVE_AUTO' };
  }
  const selectedMode = mode && ['jacket', 'song', 'holomem'].includes(mode)
    ? mode
    : randomChoice(['jacket', 'song', 'holomem']);
  const channel = await chooseAutomaticChannel(client, channelId);
  if (!channel) return { success: false, reason: 'NO_FREE_CHANNEL' };

  try {
    const round = await buildRound(selectedMode, 'auto');
    round.channelId = String(channel.id);
    round.guildId = String(channel.guildId);
    const msg = await channel.send(challengePayload(round));
    round.messageId = String(msg.id);

    // Capture the one-time global buff before persisting this challenge.  Keep it
    // queued if the database write fails, and preserve any newer admin request.
    const queuedBuff = pendingAutomaticBuff;
    await GuessChallenge.create({
      challengeId: round.roundId,
      channelId: round.channelId,
      guildId: round.guildId,
      messageId: round.messageId,
      mode: round.mode,
      answerId: round.answerId,
      answerName: round.answerName,
      revealUrl: round.revealUrl,
      active: true,
      buffGuess: queuedBuff !== null,
      buffGuessSigned: queuedBuff?.signed === true,
      spawnedAt: new Date(round.startedAt),
    });

    const wasPendingBuff = transferPendingBuff(round, queuedBuff);
    activeRounds.set(round.channelId, round);
    if (wasPendingBuff) await notifyBuffedRound(client, round);
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = null;
    nextAutoAt = null;
    if (announce) await announceAutomatic(client, channel, msg, selectedMode);
    console.log(`[guess] ${forced ? 'forced' : 'automatic'} ${selectedMode} challenge started in ${channel.id}`);
    console.log(`[guess-debug] ANSWER: ${round.answerName} (${round.answerId}) | mode=${selectedMode} | channel=${channel.id}`);
    return { success: true, round, channel, message: msg };
  } catch (err) {
    console.error('[guess] automatic spawn failed:', err);
    return { success: false, reason: 'BUILD_FAILED', error: err };
  }
}

function randomDelayMs() {
  // Uniform random delay between 60 and 300 minutes.
  const minutes = AUTO_MIN_MINUTES + Math.floor(Math.random() * (AUTO_MAX_MINUTES - AUTO_MIN_MINUTES + 1));
  return minutes * 60 * 1000;
}

function scheduleNextAutomatic(client, { retryMs = null } = {}) {
  if (!client || hasActiveAutomatic()) return null;
  if (!autoChannelIds().length) {
    console.warn('[guess] no guessChannelIds configured; automatic challenges are disabled.');
    return null;
  }
  if (autoTimer) clearTimeout(autoTimer);
  const delay = retryMs || randomDelayMs();
  nextAutoAt = new Date(Date.now() + delay);
  autoTimer = setTimeout(async () => {
    autoTimer = null;
    nextAutoAt = null;
    const result = await spawnAutomatic(client);
    if (!result.success) {
      console.warn(`[guess] automatic spawn skipped (${result.reason}); retrying later.`);
      scheduleNextAutomatic(client, { retryMs: 10 * 60 * 1000 });
    }
  }, delay);
  autoTimer.unref?.();
  console.log(`[guess] next automatic challenge scheduled for ${nextAutoAt.toISOString()}`);
  return nextAutoAt;
}

async function addHolodoriReward(userId, reward) {
  const id = String(userId);
  const now = new Date();
  await User.updateOne({ id }, { $setOnInsert: { id } }, { upsert: true }).exec();
  const match = { name: String(reward.name), rarity: String(reward.rarity), variant: null };
  // Positional update avoids fetching entire inventories for every guess reward.
  const increment = () => User.updateOne(
    { id, cards: { $elemMatch: match } },
    { $inc: { 'cards.$.count': 1 }, $set: { 'cards.$.lastAcquiredAt': now } }
  ).exec();
  const updated = await increment();
  if (updated.matchedCount) return;
  const added = await User.updateOne(
    { id, cards: { $not: { $elemMatch: match } } },
    { $push: { cards: { ...match, count: 1, locked: false, firstAcquiredAt: now, lastAcquiredAt: now } } }
  ).exec();
  // If another draw appended the same card concurrently, increment that stack.
  if (!added.matchedCount) {
    const retried = await increment();
    if (!retried.matchedCount) throw new Error('Could not grant Holodori reward safely.');
  }
}

function revealEmbed(round, { title, description, color = 0x57f287, reward = null } = {}) {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(color)
    .setTimestamp();
  if (round.revealUrl) {
    if (reward) embed.setThumbnail(round.revealUrl);
    else embed.setImage(round.revealUrl);
  }
  if (reward) {
    const rewardImage = buildHolodoriImageUrl(reward, IMAGE_BASE);
    if (rewardImage) embed.setImage(rewardImage);
  }
  return embed;
}

function manualResultComponents(round) {
  if (!round || round.kind !== 'manual') return [];
  const stamp = Date.now();
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`guess_play_again:${round.mode}:${stamp}`)
      .setLabel('Play Again')
      .setStyle(ButtonStyle.Primary)
  )];
}

async function startManualFromButton(interaction, mode) {
  const channelId = String(interaction.channelId || '');
  if (!channelId || !interaction.channel?.isTextBased?.()) {
    await interaction.reply({ content: 'Guessing can only be started in a text channel.', ephemeral: true }).catch(() => {});
    return;
  }
  if (activeRounds.has(channelId)) {
    await interaction.reply({ content: 'A guessing game is already happening here!', ephemeral: true }).catch(() => {});
    return;
  }

  // Match the original bot: the result button is single-use and starts the same mode.
  await interaction.update({ components: [] }).catch(() => {});
  try {
    const round = await buildRound(mode, 'manual', interaction.user.id);
    round.channelId = channelId;
    round.guildId = interaction.guildId;
    const msg = await interaction.channel.send(challengePayload(round));
    round.messageId = msg?.id || null;
    startRoundClock(round, msg);
    // Practice/manual rounds cannot consume a reward-challenge buff.
    activeRounds.set(channelId, round);
    editCountdown(round);
  } catch (err) {
    console.error('[guess] play-again start failed:', err);
    await interaction.followUp({ content: `Couldn't start that round: ${err.message}`, ephemeral: true }).catch(() => {});
  }
}

async function handleGuessInteraction(interaction) {
  if (!interaction?.isButton?.()) return false;
  const customId = String(interaction.customId || '');
  if (!customId.startsWith('guess_play_again:')) return false;

  const [, mode, stampRaw] = customId.split(':');
  if (!['jacket', 'song', 'holomem'].includes(mode)) {
    await interaction.reply({ content: 'That Guess button is no longer valid.', ephemeral: true }).catch(() => {});
    return true;
  }

  const stamp = Number(stampRaw || 0);
  if (!stamp || Date.now() - stamp > 30_000) {
    await interaction.update({ components: [] }).catch(() => {});
    await interaction.followUp({ content: 'That Play Again button has expired.', ephemeral: true }).catch(() => {});
    return true;
  }

  await startManualFromButton(interaction, mode);
  return true;
}

async function correctAnswer(message, round) {
  if (round.resolving || !roundIsActive(round)) return;
  if (roundExpired(round)) return endManualRound(round, message.channel, null, 'timeout');
  round.resolving = true;

  if (round.kind === 'auto') {
    const claimed = await GuessChallenge.findOneAndUpdate(
      { challengeId: round.roundId, active: true },
      { $set: { active: false, winnerId: String(message.author.id), resolvedAt: new Date() } },
      { new: true }
    ).exec();
    if (!claimed) return;
    activeRounds.delete(round.channelId);

    let reward = null;
    let rewardError = null;
    const halDeath = (await halEvent.getEffect(message.author.id))?.number === 13;
    try {
      if (!halDeath) {
      reward = pickHolodoriLoginReward(message.author.id, Math.random, { forceFiveStar: Boolean(round.buffGuess), forceSignedFiveStar: Boolean(round.buffGuessSigned) });
      await addHolodoriReward(message.author.id, reward);
      await GuessChallenge.updateOne(
        { challengeId: round.roundId },
        { $set: { reward: { rarity: reward.rarity, name: reward.name, signed: Boolean(reward.signed) } } }
      ).exec();
      }
    } catch (err) {
      rewardError = err;
      console.error('[guess] reward grant failed:', err);
    }

    const rewardLine = halDeath ? '\n\nYOU GUESSED CORRECTLY, BUT BECAUSE YOU ARE DEAD YOU GET NO CARD.' : reward
      ? `\n\n🎴 Reward: **${reward.signed ? '✍️ SIGNED ' : ''}${reward.rarity} ${reward.name}**`
      : `\n\n⚠️ The answer was accepted, but the reward could not be granted automatically.${rewardError ? ' An admin should check the logs.' : ''}`;
    const embed = revealEmbed(round, {
      title: '✅ Correct!',
      description: `${message.author} guessed **${round.answerName}** first!${rewardLine}`,
      reward,
    });
    await message.reply(await optimizedInteractionPayload({ embeds: [embed], allowedMentions: { parse: [] } })).catch(() => {});
    scheduleNextAutomatic(message.client);
    return;
  }

  activeRounds.delete(round.channelId);
  closeCountdown(round, 'correct');
  const answerElapsedSeconds = (elapsedRoundMs(round) / 1000).toFixed(2);
  let manualReward = null;
  let manualRewardError = null;
  const manualHalDeath = (await halEvent.getEffect(message.author.id))?.number === 13;
  if (round.buffGuess && !manualHalDeath) {
    try {
      manualReward = pickHolodoriLoginReward(message.author.id, Math.random, { forceFiveStar: true, forceSignedFiveStar: Boolean(round.buffGuessSigned) });
      await addHolodoriReward(message.author.id, manualReward);
    } catch (err) {
      manualRewardError = err;
      console.error('[guess] buffed manual reward failed:', err);
    }
  }
  const seconds = answerElapsedSeconds;
  const extra = round.mode === 'holomem' && round.meta.cardName ? `\n**Card:** ${round.meta.cardName}` : '';
  const embed = revealEmbed(round, {
    title: '✅ Correct!',
    description: `${message.author} successfully guessed **${round.answerName}** in \`${seconds}\` seconds!${extra}${manualHalDeath && round.buffGuess ? '\n\nYOU GUESSED CORRECTLY, BUT BECAUSE YOU ARE DEAD YOU GET NO CARD.' : manualReward ? `\n\n🎴 Reward: **${manualReward.signed ? '✍️ SIGNED ' : ''}${manualReward.rarity} ${manualReward.name}**` : (manualRewardError ? '\n\n⚠️ Reward grant failed; an admin should check logs.' : '')}`,
    reward: manualReward,
  });
  await message.reply(await optimizedInteractionPayload({
    embeds: [embed],
    components: manualResultComponents(round),
    allowedMentions: { parse: [] },
  })).catch(() => {});
}

function autoAttemptLine(round, userId) {
  if (round.kind !== 'auto') return '';
  const used = Number(round.attempts?.get(String(userId)) || 0);
  const remaining = Math.max(0, MAX_AUTO_ATTEMPTS_PER_ROUND - used);
  return `\n-# Attempts remaining: **${remaining}/${MAX_AUTO_ATTEMPTS_PER_ROUND}**`;
}

async function wrongGuess(message, round, label) {
  const tip = round.kind === 'manual' ? manualTip(round.mode) : autoAttemptLine(round, message.author.id);
  await message.reply({
    embeds: [new EmbedBuilder()
      .setTitle('❌ Incorrect')
      .setDescription(`Incorrectly guessed **${label}**.${tip}`)
      .setColor(0xed4245)],
    allowedMentions: { parse: [] },
  }).catch(() => {});
}

async function processGuess(message, round, content) {
  const data = await holo.getData();
  if (!roundIsActive(round) || round.resolving) return;
  if (roundExpired(round)) return endManualRound(round, message.channel, null, 'timeout');
  if (round.mode === 'holomem') {
    const hit = bestMatch(content, data.holomems || [], h => [h.name, h.shortName, h.id], 80);
    if (!hit) {
      await message.reply({ content: `Couldn't find a holomem matching \`${String(content).slice(0, 100)}\`.${round.kind === 'manual' ? manualTip(round.mode) : autoAttemptLine(round, message.author.id)}`, allowedMentions: { parse: [] } }).catch(() => {});
      return;
    }
    if (String(hit.item.id) === String(round.answerId)) return correctAnswer(message, round);
    return wrongGuess(message, round, hit.item.name || hit.item.shortName || hit.item.id);
  }

  const hit = bestMatch(content, data.songs || [], s => [s.title, s.id], 80);
  if (!hit) {
    await message.reply({ content: `Couldn't find a song matching \`${String(content).slice(0, 100)}\`.${round.kind === 'manual' ? manualTip(round.mode) : autoAttemptLine(round, message.author.id)}`, allowedMentions: { parse: [] } }).catch(() => {});
    return;
  }
  if (String(hit.item.id) === String(round.answerId)) return correctAnswer(message, round);
  return wrongGuess(message, round, hit.item.title || hit.item.id);
}

function giveupGateSeconds(round) {
  const total = MODE_TIME_SECONDS[round.mode] || 60;
  return total * (round.mode === 'song' ? 1 / 15 : 1 / 4);
}

async function endManualRound(round, channel, enderId, reason = 'ended') {
  if (!roundIsActive(round) || round.resolving) return;
  round.resolving = true;
  activeRounds.delete(round.channelId);
  closeCountdown(round, reason);
  if (!channel && managerClient) channel = await resolveTextChannel(managerClient, round.channelId);
  if (!channel) return;
  const title = reason === 'timeout' ? '⏰ Failed' : '🛑 Guess Ended';
  const description = reason === 'timeout'
    ? `Time ran out. The correct answer was **${round.answerName}**.`
    : `The answer was **${round.answerName}**.`;
  const embed = revealEmbed(round, { title, description, color: 0xed4245 });
  await channel.send(await optimizedInteractionPayload({
    embeds: [embed],
    components: manualResultComponents(round),
    allowedMentions: { parse: [] },
  })).catch(() => {});
}

async function hintForRound(round) {
  // Automatic public reward rounds have never offered hints.
  if (round.kind !== 'manual' && round.kind !== 'personal') {
    return { content: 'Hints are disabled for rewarded random challenges.' };
  }
  const now = Number.isFinite(round.clockStartedAt) ? performance.now() : Date.now();
  const stage = round.mode === 'song'
    ? Number(round.meta.musicStage || 1)
    : Number(round.hintStage || 0) + 1;
  const maxHints = round.mode === 'song' ? MAX_MUSIC_STAGE - 1 : MAX_TEXT_HINTS;
  if (stage > maxHints) return { content: 'All three hints have already been revealed.' };

  // A hint is determined by its stage, not by how many times -hint is spammed.
  // On a personal 60-second round this leaves just 30 seconds with all hints.
  const neededMs = HINT_UNLOCK_SECONDS[stage - 1] * 1000;
  const elapsedMs = elapsedRoundMs(round);
  if (elapsedMs < neededMs) {
    const remaining = Math.ceil((neededMs - elapsedMs) / 1000);
    return { content: `Hint ${stage}/3 unlocks in **${remaining} ${remaining === 1 ? 'second' : 'seconds'}** (at ${HINT_UNLOCK_SECONDS[stage - 1]}s).` };
  }
  if (round.lastHintAt && now - round.lastHintAt < HINT_COOLDOWN_MS) {
    return { content: 'Please wait a moment before the next hint.' };
  }
  if (round.hintPending) return { content: 'A hint is already being prepared.' };
  round.hintPending = true;
  try {
    if (round.mode === 'song') {
      const next = stage + 1;
      const clip = await clipMp3(round.meta.audioFull, round.meta.window, STAGE_SECONDS[next]);
      round.meta.musicStage = next;
      round.media = clip;
      round.lastHintAt = Number.isFinite(round.clockStartedAt) ? performance.now() : Date.now();
      return {
        embeds: [new EmbedBuilder().setTitle(`Guess Hint — Stage ${stage}/3`)
          .setDescription(`Here's **${STAGE_SECONDS[next]}s** of the same song section.`).setColor(0xfee75c)],
        files: [new AttachmentBuilder(clip, { name: 'clip.mp3' })],
      };
    }

    const lines = [];
    const files = [];
    if (round.mode === 'jacket') {
      const song = round.meta.song ||
        (await holo.getData()).songs.find(s => String(s.id) === String(round.answerId)) || {};
      if (stage >= 1) {
        if (round.meta.generationHint === undefined) round.meta.generationHint = generationHint(song);
        lines.push(`**Hint 1 — Generation:** ${round.meta.generationHint || 'Unavailable'}`);
      }
      if (stage >= 2) {
        if (round.meta.randomDifficultyHint === undefined) round.meta.randomDifficultyHint = jacketDifficultyHint(round, song);
        lines.push(`**Hint 2 — Chart difficulty:** ${round.meta.randomDifficultyHint}`);
      }
      if (stage >= 3) lines.push(`**Hint 3 — Song length:** ${lengthHint(song)}`);
    } else {
      if (stage >= 1) lines.push(`**Hint 1 — Card rarity:** ${'★'.repeat(Math.max(1, Math.min(5, Number(round.meta.rarity || 0))))}`);
      if (stage >= 2) {
        const gen = memberGeneration(round.answerName);
        lines.push(gen ? `**Hint 2 — Generation:** ${gen}` : `**Hint 2 — Name length:** ${Array.from(round.answerName).length} characters`);
      }
      if (stage >= 3) {
        const image = round.meta.hintSource && round.meta.hintRegion
          ? await expandCrop(round.meta.hintSource, round.meta.hintRegion) : null;
        if (image) {
          files.push(new AttachmentBuilder(image, { name: 'holomem-hint.png' }));
          lines.push('**Hint 3 — Larger card crop:**');
        } else lines.push(`**Hint 3 — Name initial:** ${Array.from(round.answerName)[0]}`);
      }
    }
    round.hintStage = stage;
    round.lastHintAt = Number.isFinite(round.clockStartedAt) ? performance.now() : Date.now();
    return {
      embeds: [new EmbedBuilder().setTitle(`Guess Hint — Stage ${stage}/3`)
        .setDescription(lines.join('\n')).setColor(0xfee75c)],
      ...(files.length ? { files } : {}),
    };
  } finally {
    round.hintPending = false;
  }
}

async function handleControlMessage(message, round, command) {
  if (command === 'time') {
    if (round.kind === 'auto') return message.reply({ content: 'This reward challenge has no time limit.', allowedMentions: { parse: [] } });
    return message.reply({ content: timeReply(round), allowedMentions: { parse: [] } });
  }

  if (command === 'hint') {
    try {
      const hint = await hintForRound(round);
      if (!roundIsActive(round) || round.resolving) return;
      if (roundExpired(round)) return endManualRound(round, message.channel, null, 'timeout');
      return message.reply({ ...hint, allowedMentions: { parse: [] } });
    } catch (err) {
      return message.reply({ content: `Couldn't generate the hint: ${err.message}`, allowedMentions: { parse: [] } });
    }
  }

  if (command === 'end') {
    if (round.kind === 'auto') return message.reply({ content: 'Reward challenges cannot be ended by players.', allowedMentions: { parse: [] } });
    if (String(message.author.id) !== String(round.starterId)) {
      if (!round.guessers.has(String(message.author.id))) {
        return message.reply({ content: 'You must make at least one guess before giving up.', allowedMentions: { parse: [] } });
      }
      const remaining = giveupGateSeconds(round) - elapsedRoundMs(round) / 1000;
      if (remaining > 0) {
        return message.reply({ content: `Cannot end the guess for another \`${Math.round(remaining)}\` seconds.`, allowedMentions: { parse: [] } });
      }
    }
    return endManualRound(round, message.channel, message.author.id, 'ended');
  }
  return null;
}

function jstDayBounds(now = new Date()) {
  const shifted = new Date(now.getTime() + JST_OFFSET_MS);
  const startShifted = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
    0, 0, 0, 0
  );
  const start = new Date(startShifted - JST_OFFSET_MS);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

async function getDailyRewardCount(userId, now = new Date()) {
  const { start, end } = jstDayBounds(now);
  return GuessChallenge.countDocuments({
    winnerId: String(userId),
    resolvedAt: { $gte: start, $lt: end },
    'reward.name': { $exists: true, $ne: null },
  }).exec();
}

async function getAutomaticGuessLock(round, userId) {
  if (!round || round.kind !== 'auto' || hasUnlimitedPersonalGuesses(userId)) return null;
  const rewards = await getDailyRewardCount(userId);
  if (rewards < DAILY_REWARD_LIMIT) return null;
  const { end } = jstDayBounds();
  return { rewards, resetsAt: end.getTime() };
}

function transferPendingBuff(round, queuedBuff = pendingAutomaticBuff) {
  if (round.kind !== 'auto' || !queuedBuff) return false;
  round.buffGuess = true;
  round.buffGuessSigned = queuedBuff.signed === true;
  // Don't discard a new buff queued while this round was being created.
  if (pendingAutomaticBuff === queuedBuff) pendingAutomaticBuff = null;
  return true;
}

function buffGuessDescription(round) {
  const kind = round.kind === 'auto' ? 'Automatic' : 'Manual';
  return `**${kind} ${modeTitle(round.mode)}** in <#${round.channelId}>` +
    (round.messageId ? ` (message: https://discord.com/channels/${round.guildId}/${round.channelId}/${round.messageId})` : '') +
    `\n**Answer:** ${round.answerName}`;
}

async function notifyBuffedRound(client, round) {
  try {
    const admin = await client.users.fetch(BUFF_ADMIN_ID);
    await admin.send(`Queued ${round.buffGuessSigned ? "SIGNED 5★" : "5★"} buff activated for ${buffGuessDescription(round)}.`);
  } catch (err) {
    console.warn('[guess] Could not privately notify admin about queued buff:', err.message);
  }
}

async function buffGuess(message, { signed = false } = {}) {
  if (message.author?.bot || String(message.author?.id) !== BUFF_ADMIN_ID) return;
  if (!message.guildId || !message.channelId) return;

  // A prefix message cannot be ephemeral: require deletion to avoid leaking the operation.
  try {
    await message.delete();
  } catch (err) {
    console.warn('[guess] Cannot delete !buffguess; no buff applied:', err.message);
    await message.author.send('Could not delete !buffguess. Grant the bot Manage Messages permission and try again. No buff was applied.').catch(() => {});
    return;
  }

  // The admin command may be sent in a private channel that never hosts Guess.
  // There is at most one active automatic reward challenge at a time.
  const round = [...activeRounds.values()].find(r => r.kind === 'auto' && !r.resolving);
  if (round) {
    try {
      const result = await GuessChallenge.updateOne(
        { challengeId: round.roundId, active: true }, { $set: { buffGuess: true, buffGuessSigned: Boolean(signed) } }
      ).exec();
      if (!result.matchedCount) throw new Error('The round was already resolved.');
    } catch (err) {
      console.error('[guess] Failed to persist buff:', err);
      await message.author.send('Could not buff this round; database update failed or round ended.').catch(() => {});
      return;
    }
    round.buffGuess = true;
    round.buffGuessSigned = Boolean(signed);
    await message.author.send(`Current guess has been buffed (${signed ? "guaranteed SIGNED 5★" : "5★, 80% regular / 20% signed"}): ${buffGuessDescription(round)}.`).catch(() => {});
  } else {
    pendingAutomaticBuff = { signed: Boolean(signed) };
    await message.author.send(`The next Guess reward challenge (in any playable Guess channel) is queued for a one-time ${signed ? "SIGNED 5★" : "5★"} buff. I will DM you its mode, channel and answer when it starts.`).catch(() => {});
  }
}

async function handleMessage(message) {
  if (!message || message.author?.bot || !message.content?.startsWith(GUESS_PREFIX)) return false;
  if (message.content.startsWith('-#')) return false;
  const personal = activePersonalRounds.get(String(message.author.id));
  if (personal && String(personal.channelId) === String(message.channel.id)) {
    const text = message.content.slice(GUESS_PREFIX.length).trim();
    if (!text) return true;
    await handlePersonalMessage(message, personal, text);
    return true;
  }
  const round = activeRounds.get(String(message.channel.id));
  if (!round) return false;
  if (round.resolving) return true;
  if (roundExpired(round)) {
    await endManualRound(round, message.channel, null, 'timeout');
    return true;
  }
  const content = message.content.slice(GUESS_PREFIX.length).trim();
  if (!content) return true;
  const command = content.toLowerCase().replace(/\s+/g, '');
  if (['hint', 'end', 'time'].includes(command)) {
    await handleControlMessage(message, round, command);
    return true;
  }

  if (round.kind === 'auto') {
    try {
      const lock = await getAutomaticGuessLock(round, message.author.id);
      if (lock) {
        const resetTimestamp = Math.ceil(lock.resetsAt / 1000);
        await message.reply({
          content: `⏳ You've already earned **${lock.rewards}/${DAILY_REWARD_LIMIT}** Guess Challenge rewards today. You can guess for rewards again <t:${resetTimestamp}:R> (midnight JST).`,
          allowedMentions: { parse: [] },
        }).catch(() => {});
        return true;
      }
    } catch (err) {
      console.error('[guess] daily reward-cap check failed:', err);
      await message.reply({
        content: 'Could not verify Guess Challenge eligibility right now. Please try again in a moment.',
        allowedMentions: { parse: [] },
      }).catch(() => {});
      return true;
    }

    if (!(round.attempts instanceof Map)) round.attempts = new Map();
    const userId = String(message.author.id);
    const usedAttempts = Number(round.attempts.get(userId) || 0);
    if (usedAttempts >= MAX_AUTO_ATTEMPTS_PER_ROUND) {
      await message.reply({
        content: `❌ You've used all **${MAX_AUTO_ATTEMPTS_PER_ROUND}** attempts for this Guess Challenge.`,
        allowedMentions: { parse: [] },
      }).catch(() => {});
      return true;
    }
    round.attempts.set(userId, usedAttempts + 1);
  }

  round.guessers.add(String(message.author.id));
  try {
    await processGuess(message, round, content);
  } catch (err) {
    console.error('[guess] guess processing failed:', err);
    await message.reply({ content: 'Guess processing failed. Please try again in a moment.', allowedMentions: { parse: [] } }).catch(() => {});
  }
  return true;
}

async function slashHint(interaction) {
  // If the user summoned a personal round in this channel, hint that round
  // rather than an unrelated regular Guess round running beside it.
  const userId = String(interaction.user.id);
  const personal = activePersonalRounds.get(userId);
  if (personal && String(personal.channelId) === String(interaction.channelId)) {
    if (personal.resolving) {
      return interaction.reply({ content: 'Your personal guess is already finishing.', ephemeral: true });
    }
    if (roundExpired(personal)) {
      await completePersonalRound(personal, interaction.channel, 'timeout');
      return interaction.reply({ content: 'Your personal guess has ended.', ephemeral: true });
    }
    // Audio-hint generation can take longer than Discord's 3-second ACK window.
    await interaction.deferReply({ ephemeral: true });
    try {
      const hint = await hintForRound(personal);
      if (activePersonalRounds.get(userId) !== personal || personal.resolving ||
          roundExpired(personal)) {
        if (activePersonalRounds.get(userId) === personal && !personal.resolving) {
          await completePersonalRound(personal, interaction.channel, 'timeout');
        }
        return interaction.editReply({ content: 'Your personal guess has ended.', embeds: [], files: [] });
      }
      return interaction.editReply({ ...hint, allowedMentions: { parse: [] } });
    } catch (err) {
      return interaction.editReply({ content: `Couldn't generate the hint: ${err.message}`, embeds: [], files: [] });
    }
  }

  // Keep the existing manual and automatic Guess /guess hint behavior intact.
  const round = activeRounds.get(String(interaction.channelId));
  if (!round) return interaction.reply({ content: "There's no active round here.", ephemeral: true });
  if (round.resolving) return interaction.reply({ content: "This guess is already finishing.", ephemeral: true });
  try {
    if (roundExpired(round)) {
      await endManualRound(round, interaction.channel, null, 'timeout');
      return interaction.reply({ content: 'This guess has ended.', ephemeral: true });
    }
    const hint = await hintForRound(round);
    if (!roundIsActive(round) || round.resolving || roundExpired(round)) {
      if (roundIsActive(round) && !round.resolving) await endManualRound(round, interaction.channel, null, 'timeout');
      return interaction.reply({ content: 'This guess has ended.', ephemeral: true });
    }
    await interaction.reply({ ...hint, allowedMentions: { parse: [] } });
  } catch (err) {
    await interaction.reply({ content: `Couldn't generate the hint: ${err.message}`, ephemeral: true });
  }
}

function interactionRound(interaction) {
  const personal = activePersonalRounds.get(String(interaction.user.id));
  return personal && String(personal.channelId) === String(interaction.channelId)
    ? personal : activeRounds.get(String(interaction.channelId));
}

async function slashTime(interaction) {
  const round = interactionRound(interaction);
  if (!round) return interaction.reply({ content: "There's no active round here.", ephemeral: true });
  if (roundExpired(round) && !round.resolving) {
    if (round.kind === 'personal') await completePersonalRound(round, interaction.channel, 'timeout');
    else await endManualRound(round, interaction.channel, null, 'timeout');
  }
  return interaction.reply({ content: timeReply(round) });
}

async function slashEnd(interaction) {
  const round = interactionRound(interaction);
  if (!round) return interaction.reply({ content: "There's no active round here.", ephemeral: true });
  if (round.kind === 'auto') return interaction.reply({ content: 'Reward challenges cannot be ended by players.', ephemeral: true });
  if (round.resolving) return interaction.reply({ content: 'This guess is already finishing.', ephemeral: true });
  if (roundExpired(round)) {
    if (round.kind === 'personal') await completePersonalRound(round, interaction.channel, 'timeout');
    else await endManualRound(round, interaction.channel, null, 'timeout');
    return interaction.reply({ content: 'Time is up.', ephemeral: true });
  }
  const userId = String(interaction.user.id);
  if (userId !== String(round.starterId)) {
    if (!round.guessers.has(userId)) return interaction.reply({ content: 'You must make at least one guess before giving up.', ephemeral: true });
    const remaining = giveupGateSeconds(round) - elapsedRoundMs(round) / 1000;
    if (remaining > 0) return interaction.reply({ content: `Cannot end the guess for another \`${Math.round(remaining)}\` seconds.`, ephemeral: true });
  }
  await interaction.deferReply({ ephemeral: true });
  if (round.kind === 'personal') {
    if (roundIsActive(round) && !round.resolving) await completePersonalRound(round, interaction.channel, roundExpired(round) ? 'timeout' : 'ended');
  } else await endManualRound(round, interaction.channel, userId, roundExpired(round) ? 'timeout' : 'ended');
  await interaction.editReply('Ended.');
}

async function restoreAutomaticRounds(client) {
  const docs = await GuessChallenge.find({ active: true }).sort({ spawnedAt: 1 }).lean().exec();
  if (!docs.length) return 0;
  let restored = 0;
  for (const doc of docs) {
    const channel = await resolveTextChannel(client, doc.channelId);
    if (!channel) {
      await GuessChallenge.updateOne({ challengeId: doc.challengeId }, { $set: { active: false, resolvedAt: new Date() } }).exec();
      continue;
    }
    if (activeRounds.has(String(doc.channelId))) continue;
    activeRounds.set(String(doc.channelId), {
      roundId: doc.challengeId,
      kind: 'auto',
      mode: doc.mode,
      answerId: doc.answerId,
      answerName: doc.answerName,
      revealUrl: doc.revealUrl || null,
      starterId: null,
      startedAt: new Date(doc.spawnedAt || doc.createdAt || Date.now()).getTime(),
      createdAt: Date.now(),
      guessers: new Set(),
      attempts: new Map(),
      hintStage: 0,
      lastHintAt: 0,
      resolving: false,
      buffGuess: Boolean(doc.buffGuess),
      buffGuessSigned: Boolean(doc.buffGuessSigned),
      channelId: String(doc.channelId),
      guildId: String(doc.guildId),
      messageId: String(doc.messageId || ''),
      media: null,
      mediaName: null,
      meta: {},
    });
    restored += 1;
  }
  return restored;
}

async function sweepTimeouts() {
  // Claim expired rounds synchronously before any channel/API I/O. Do not let
  // one slow Discord request block the timers of other players.
  const tasks = [];
  for (const round of [...activePersonalRounds.values(), ...activeRounds.values()]) {
    if (roundDurationSeconds(round) === null || !roundIsActive(round)) continue;
    if (roundExpired(round)) {
      if (round.resolving) continue; // An answer accepted before the deadline is being checked.
      const channel = round.timerMessage?.channel || null;
      tasks.push(round.kind === 'personal'
        ? completePersonalRound(round, channel, 'timeout')
        : endManualRound(round, channel, null, 'timeout'));
    }
  }
  const results = await Promise.allSettled(tasks);
  for (const result of results) {
    if (result.status === 'rejected') console.error('[guess] timeout resolution failed:', result.reason);
  }
}

async function startGuessManager(client) {
  managerClient = client;
  if (started) return;
  started = true;
  client.on('interactionCreate', interaction => {
    handleGuessInteraction(interaction).catch(err => console.error('[guess] button interaction failed:', err));
  });
  try {
    const restored = await restoreAutomaticRounds(client);
    console.log(`[guess] manager started; restored ${restored} automatic challenge(s).`);
  } catch (err) {
    console.error('[guess] failed to restore automatic challenges:', err);
  }
  timeoutInterval = setInterval(() => sweepTimeouts().catch(err => console.error('[guess] timeout sweep error:', err)), 1000);
  timeoutInterval.unref?.();
  if (!hasActiveAutomatic()) scheduleNextAutomatic(client);
}

async function clearAllGuesses(client) {
  // Close MongoDB challenges first so they cannot be restored after a restart.
  const now = new Date();
  const closed = await GuessChallenge.updateMany(
    { active: true },
    { $set: { active: false, resolvedAt: now } }
  ).exec();

  if (autoTimer) clearTimeout(autoTimer);
  autoTimer = null;
  nextAutoAt = null;

  const rounds = [...activeRounds.values(), ...activePersonalRounds.values()];
  activePersonalRounds.clear();
  // Mark the round as ending before removing it from active state.
  for (const round of rounds) {
    round.resolving = true;
    round.countdownClosed = true;
  }
  activeRounds.clear();
  const pendingBuffs = pendingAutomaticBuff ? 1 : 0;
  pendingAutomaticBuff = null;

  let removedMessages = 0;
  let failedMessages = 0;
  for (const round of rounds) {
    if (!round.messageId) continue;
    try {
      const channel = await resolveTextChannel(client, round.channelId);
      if (!channel?.messages?.fetch) {
        failedMessages += 1;
        continue;
      }
      const challengeMessage = await channel.messages.fetch(String(round.messageId));
      await challengeMessage.delete();
      removedMessages += 1;
    } catch (err) {
      // The challenge can still be safely closed even if its post was removed already.
      if (err?.code !== 10008) {
        failedMessages += 1;
        console.warn(`[guess] Could not delete challenge post in ${round.channelId}:`, err.message);
      }
    }
  }

  // Do not force a new challenge immediately; resume normal random scheduling.
  if (started && (client || managerClient)) scheduleNextAutomatic(client || managerClient);
  console.log(`[guess] admin cleared ${rounds.length} rounds; database closed ${closed.modifiedCount || 0}; cleared ${pendingBuffs} queued buffs.`);
  return { rounds: rounds.length, dbClosed: closed.modifiedCount || 0, removedMessages, failedMessages, pendingBuffs };
}

function stopGuessManager() {
  if (timeoutInterval) clearInterval(timeoutInterval);
  if (autoTimer) clearTimeout(autoTimer);
  timeoutInterval = null;
  autoTimer = null;
  nextAutoAt = null;
  started = false;
  activePersonalRounds.clear();
  pendingAutomaticBuff = null;
}

function getStatus() {
  return {
    activeRounds: [...activeRounds.values(), ...activePersonalRounds.values()].map(r => ({ channelId: r.channelId, kind: r.kind, mode: r.mode, answerName: r.answerName })),
    nextAutoAt,
  };
}

module.exports = {
  MODE_TIME_SECONDS,
  activeRounds,
  activePersonalRounds,
  startPersonalGuess,
  hasUnlimitedPersonalGuesses,
  jstDayKey,
  startGuessManager,
  stopGuessManager,
  sendManual,
  spawnAutomatic,
  scheduleNextAutomatic,
  handleMessage,
  buffGuess,
  revealYandereGuessAnswer,
  clearAllGuesses,
  slashHint,
  slashTime,
  slashEnd,
  handleGuessInteraction,
  getStatus,
};
