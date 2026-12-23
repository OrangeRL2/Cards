'use strict';

const crypto = require('node:crypto');
const mongoose = require('mongoose');
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder,
  ButtonStyle,
} = require('discord.js');
const User = require('../../models/User');
const HolodoriPersonalGuessDay = require('../../models/HolodoriPersonalGuessDay');
const GuessChallenge = require('../../models/GuessChallenge');
const guessManager = require('../../jobs/guessManager');
const { pickHolodoriCombineReward, buildHolodoriImageUrl } = require('../../utils/holodoriLoginReward');
const { chooseThreeStars, buildCombineQuery, buildCombinePipeline } = require('../../utils/holodoriCombine');
const COMBINE = require('../../config/holodoriCombine');
const PERSONAL_GUESS = require('../../config/holodoriPersonalGuess');
const { installLocalImageTransport } = require('../../utils/localizeInteractionEmbeds');

const IMAGE_BASE = process.env.IMAGE_BASE || 'http://152.69.195.48/images';
const MENU_LIFETIME_MS = 10 * 60_000;
// Match the ordinary daily summon and shared reward limits in guessManager.
const DAILY_SUMMON_LIMIT = 2;
const DAILY_REWARD_LIMIT = 2;

function jstDayKey(now = new Date()) {
  return new Date(now.getTime() + 9 * 60 * 60_000).toISOString().slice(0, 10);
}
function row(...buttons) { return new ActionRowBuilder().addComponents(...buttons); }
function navButton(session, userId, action, label, style = ButtonStyle.Secondary, disabled = false) {
  return new ButtonBuilder()
    .setCustomId(`holohub:${session}:${action}:${userId}`)
    .setLabel(label).setStyle(style).setDisabled(disabled);
}
function navRow(session, userId) {
  return row(navButton(session, userId, 'home', 'Back to Hub'));
}
function memoryEmbed() {
  return new EmbedBuilder().setTitle('Holodori Memories (MEM)')
    .setColor(0x95a5a6)
    .setDescription('**Release date: TBD**\n\nPlanned crafting rules:\n• Big 4 memories: relevant 5★ 001 cards.\n• Event memories: relevant 5★ 003 cards, plus 4★ cards for any additional featured members.\n• Story memories: relevant members’ 4★ cards.\n• Graduated members are exempt from required materials.\n\nMEM crafting is not active yet.');
}

async function getEligibleCards(userId) {
  // Filter on the server rather than transferring a full inventory to Node.
  const docs = await User.aggregate([
    { $match: { id: String(userId) } },
    { $project: { _id: 0, available: { $filter: {
      input: { $ifNull: ['$cards', []] }, as: 'card', cond: { $and: [
        { $eq: ['$$card.rarity', '★★★'] },
        { $ne: ['$$card.locked', true] },
        { $eq: [{ $ifNull: ['$$card.variant', null] }, null] },
        { $gt: ['$$card.count', 0] },
      ] },
    } } } },
  ]).exec();
  return docs[0]?.available || [];
}

async function getHubStats(userId) {
  // Server-side summation avoids a multi-thousand-card response merely to
  // show the number of 3★ cards available for combining.
  const unlimited = guessManager.hasUnlimitedPersonalGuesses(String(userId));
  const dayJST = jstDayKey();
  const start = new Date(dayJST + 'T00:00:00+09:00');
  const end = new Date(start.getTime() + 24 * 60 * 60_000);
  const [docs, usage, rewards] = await Promise.all([
    User.aggregate([
      { $match: { id: String(userId) } },
      { $project: { _id: 0, holodoriBonusGuesses: 1, available: { $filter: {
        input: { $ifNull: ['$cards', []] }, as: 'card', cond: { $and: [
          { $eq: ['$$card.rarity', '★★★'] },
          { $ne: ['$$card.locked', true] },
          { $eq: [{ $ifNull: ['$$card.variant', null] }, null] },
          { $gt: ['$$card.count', 0] },
        ] },
      } } } },
      { $project: {
        holodoriBonusGuesses: { $ifNull: ['$holodoriBonusGuesses', 0] },
        availableAll: { $sum: { $map: { input: '$available', as: 'card', in: '$$card.count' } } },
        availableSpare: { $sum: { $map: { input: '$available', as: 'card', in:
          { $max: [0, { $subtract: ['$$card.count', 1] }] } } } },
      } },
    ]).exec(),
    unlimited ? Promise.resolve(null) : HolodoriPersonalGuessDay.findOne({ userId: String(userId), dayJST })
      .select('summons').lean().exec(),
    unlimited ? Promise.resolve(0) : GuessChallenge.countDocuments({
      winnerId: String(userId),
      resolvedAt: { $gte: start, $lt: end },
      'reward.name': { $exists: true, $ne: null },
    }).exec(),
  ]);
  return {
    all: Number(docs[0]?.availableAll || 0),
    spare: Number(docs[0]?.availableSpare || 0),
    summons: Number(usage?.summons || 0),
    bonus: Math.max(0, Number(docs[0]?.holodoriBonusGuesses || 0)),
    rewards: Number(rewards || 0),
    unlimited,
  };
}

function ordinaryRemaining(stats) {
  return stats.rewards >= DAILY_REWARD_LIMIT
    ? 0
    : Math.max(0, DAILY_SUMMON_LIMIT - stats.summons);
}

function guessSummonStatus(stats) {
  const daily = stats.unlimited ? 'Unlimited' : `${ordinaryRemaining(stats)}/${DAILY_SUMMON_LIMIT}`;
  return `Summons remaining today (JST): **${daily}**\nBonus summons available: **${stats.bonus}**` +
    (!stats.unlimited && stats.rewards >= DAILY_REWARD_LIMIT
      ? '\nDaily Guess reward cap reached; bonus summons can still be used.'
      : '');
}

function hubPayload(session, userId, stats) {
  return {
    content: null,
    embeds: [new EmbedBuilder().setTitle('Holodori Card Center').setColor(0x5ab3f4)
      .setDescription('Choose a feature below. You can also skip this hub with `/holodori combine` or `/holodori guess`.')
      .addFields(
        { name: 'Combine Cards', value: `Spend **${COMBINE.cost} × 3★** for a 4★/5★ roll.\nUsable spare copies: **${stats.spare}** (${stats.all} if last copies are allowed).`, inline: false },
        { name: 'Personal Guess', value: `${guessSummonStatus(stats)}\n60 seconds, unlimited guesses, only you can answer.`, inline: false },
        { name: 'Memories (MEM)', value: '**Release date: TBD** — recipe preview only.', inline: false },
      )],
    components: [row(
      navButton(session, userId, 'combine', 'Combine Cards', ButtonStyle.Primary),
      navButton(session, userId, 'guess', 'Personal Guess', ButtonStyle.Success),
      navButton(session, userId, 'memories', 'Memories (TBD)'),
      navButton(session, userId, 'home', 'Refresh'),
    )],
  };
}
function combineMenuPayload(session, userId, stats) {
  return {
    content: null,
    embeds: [new EmbedBuilder().setTitle('Holodori — Combine Cards').setColor(0x5ab3f4)
      .setDescription(`Exchange **${COMBINE.cost} unlocked 3★ cards** for one 4★/5★ draw.\n\n` +
        `**Spare copies:** ${stats.spare} (keeps one of every card)\n` +
        `**All unlocked copies:** ${stats.all}\n\n` +
        'The next screen shows the exact cards that will be spent and asks for confirmation.')],
    components: [row(
      navButton(session, userId, 'combine-spare', 'Keep One', ButtonStyle.Primary, stats.spare < COMBINE.cost),
      navButton(session, userId, 'combine-all', 'Use Last Copies', ButtonStyle.Danger, stats.all < COMBINE.cost),
    ), navRow(session, userId)],
  };
}
function guessModeMultiplierLabel(mode) {
  const multiplier = PERSONAL_GUESS.modeHigherTierMultipliers[mode];
  return `${Number(multiplier).toFixed(2)}×`;
}
function guessMenuPayload(session, userId, stats) {
  const out = !stats.unlimited && ordinaryRemaining(stats) === 0 && stats.bonus <= 0;
  return {
    content: null,
    embeds: [new EmbedBuilder().setTitle('Holodori — Personal Guess').setColor(0x5ab3f4)
      .setDescription(`${guessSummonStatus(stats)}\n\n` +
        '**Rules:** 60 seconds, unlimited guesses, summoner-only answers. A summon counts even if you fail. Wrong guesses reduce the maximum reward.\n' +
        (stats.unlimited ? '' : 'Ordinary summons share the two-reward daily limit with wild Guess. Bonus summons can be used after that limit or after your daily summons run out. Unused bonus summons carry over.\n\n') +
        `**Reward multipliers (4★/5★):**\n` +
        `Random: ${guessModeMultiplierLabel('random')}\n` +
        `Jacket: ${guessModeMultiplierLabel('jacket')}\n` +
        `Song: ${guessModeMultiplierLabel('song')}\n` +
        `Holomem: ${guessModeMultiplierLabel('holomem')}\n` +
        `BW (grayscale Jacket): ${guessModeMultiplierLabel('bw')}\n` +
        `30px (tiny Jacket crop): ${guessModeMultiplierLabel('30px')}\n` +
        `BW + 30px (combined): ${guessModeMultiplierLabel('bw30px')}\n\n` +
        'Select a mode to post your personal challenge in this channel.')],
    components: [row(
      navButton(session, userId, 'guess-random', 'Random', ButtonStyle.Primary, out),
      navButton(session, userId, 'guess-jacket', 'Jacket', ButtonStyle.Secondary, out),
      navButton(session, userId, 'guess-song', 'Song', ButtonStyle.Secondary, out),
      navButton(session, userId, 'guess-holomem', 'Holomem', ButtonStyle.Secondary, out),
    ), row(
      navButton(session, userId, 'guess-bw', `BW (${guessModeMultiplierLabel('bw')})`, ButtonStyle.Secondary, out),
      navButton(session, userId, 'guess-30px', `30px (${guessModeMultiplierLabel('30px')})`, ButtonStyle.Secondary, out),
      navButton(session, userId, 'guess-bw30px', `BW+30px (${guessModeMultiplierLabel('bw30px')})`, ButtonStyle.Secondary, out),
    ), navRow(session, userId)],
  };
}

async function combine(interaction, { keepOneOverride = null, fromHub = false, session = null } = {}) {
  const userId = String(interaction.user.id);
  const keepOne = keepOneOverride === null
    ? interaction.options?.getBoolean?.('keep_one') !== false
    : Boolean(keepOneOverride);
  const onlyCard = interaction.options?.getString?.('card') || '';
  installLocalImageTransport(interaction);
  if (!interaction.deferred && !interaction.replied) await interaction.deferReply({ ephemeral: true });
  const back = fromHub ? [navRow(session, userId)] : [];
  let savedReward = null;
  try {
    const available = await getEligibleCards(userId);
    const selected = chooseThreeStars(available, { cost: COMBINE.cost, keepOne, onlyCard });
    if (!selected) {
      const extra = keepOne ? ' Try “Use Last Copies” if you wish to sacrifice your last copies.' : '';
      await interaction.editReply({ content: `You need **${COMBINE.cost} unlocked 3★ Holodori cards** to combine.${extra}`, embeds: [], components: back });
      return;
    }
    const lines = selected.map(c => `• ${c.name} × ${c.qty}`);
    const embed = new EmbedBuilder()
      .setTitle('Holodori Combine — Confirmation')
      .setColor(0x5ab3f4)
      .setDescription(`These **${COMBINE.cost} cards** will be permanently consumed:\n${lines.join('\n')}\n\nLocked cards are never consumed.\n${keepOne ? 'One copy of every card is protected.' : 'You allowed your last copies to be used.'}`);
    const uid = crypto.randomBytes(6).toString('hex');
    const yes = `hcombine:yes:${uid}:${userId}`;
    const no = `hcombine:no:${uid}:${userId}`;
    const buttons = row(
      new ButtonBuilder().setCustomId(yes).setLabel('Combine 10').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(no).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    const reply = await interaction.editReply({ content: null, embeds: [embed], components: [buttons] });
    let button;
    try {
      button = await reply.awaitMessageComponent({
        filter: i => i.user.id === userId && (i.customId === yes || i.customId === no),
        time: 60_000,
      });
    } catch (_) {
      await interaction.editReply({ content: 'Combine cancelled (confirmation expired).', embeds: [], components: back }).catch(() => {});
      return;
    }
    await button.deferUpdate();
    if (button.customId === no) {
      await interaction.editReply({ content: 'Combine cancelled. No cards were consumed.', embeds: [], components: back });
      return;
    }

    // A single atomic document update checks every selected stack first.
    const reward = pickHolodoriCombineReward(userId);
    const when = new Date();
    const rewardId = new mongoose.Types.ObjectId();
    const result = await User.collection.updateOne(
      buildCombineQuery(userId, selected),
      buildCombinePipeline(selected, reward, when, rewardId)
    );
    if (!result.matchedCount) {
      await interaction.editReply({ content: 'Your inventory changed or a card was locked. Nothing was consumed. Please try again.', embeds: [], components: back });
      return;
    }
    savedReward = reward;
    const won = new EmbedBuilder()
      .setTitle('Holodori Combine — Result')
      .setColor(0x57f287)
      .setDescription(`Consumed **${COMBINE.cost} × 3★** cards.\n\nYou received **${reward.signed ? 'SIGNED ' : ''}${reward.rarity} ${reward.name}**!`)
      .setImage(buildHolodoriImageUrl(reward, IMAGE_BASE));
    await interaction.editReply({ content: null, embeds: [won], components: back });
  } catch (err) {
    console.error('[holodori] combine failed:', err);
    const message = savedReward
      ? `Combine completed and ${savedReward.rarity} ${savedReward.name} was granted, but the result could not be displayed. Do not retry without checking your inventory.`
      : 'Combine could not complete. Check your inventory if you are unsure.';
    await interaction.editReply({ content: message, embeds: [], components: back }).catch(() => {});
  }
}

async function hub(interaction) {
  installLocalImageTransport(interaction);
  await interaction.deferReply({ ephemeral: true });
  const userId = String(interaction.user.id);
  const session = crypto.randomBytes(5).toString('hex');
  const idPrefix = `holohub:${session}:`;
  async function showHome() {
    await interaction.editReply(hubPayload(session, userId, await getHubStats(userId)));
  }
  try {
    await showHome();
  } catch (err) {
    console.error('[holodori] hub failed:', err);
    await interaction.editReply({ content: 'Could not load your Holodori hub. Please try again.', embeds: [], components: [] }).catch(() => {});
    return;
  }
  const message = await interaction.fetchReply();
  const collector = message.createMessageComponentCollector({
    time: MENU_LIFETIME_MS, filter: i => i.customId.startsWith(idPrefix),
  });
  let busy = false;
  collector.on('collect', async i => {
    if (String(i.user.id) !== userId) {
      await i.reply({ content: 'This Holodori menu belongs to another player.', ephemeral: true }).catch(() => {});
      return;
    }
    if (busy) {
      await i.reply({ content: 'Finish your current Holodori action first.', ephemeral: true }).catch(() => {});
      return;
    }
    const parts = i.customId.split(':');
    const action = parts[2];
    if (parts[3] !== userId) return;
    busy = true;
    try {
      if (action.startsWith('guess-')) {
        // Reply publicly to the button so the actual challenge is visible in
        // the channel, while the private hub remains available for navigation.
        await guessManager.startPersonalGuess(i, action.slice('guess-'.length));
        await showHome();
      } else if (action === 'combine-spare' || action === 'combine-all') {
        await i.deferUpdate();
        await combine(i, { keepOneOverride: action === 'combine-spare', fromHub: true, session });
      } else {
        await i.deferUpdate();
        if (action === 'home') await showHome();
        else if (action === 'combine') await interaction.editReply(combineMenuPayload(session, userId, await getHubStats(userId)));
        else if (action === 'guess') await interaction.editReply(guessMenuPayload(session, userId, await getHubStats(userId)));
        else if (action === 'memories') await interaction.editReply({ content: null, embeds: [memoryEmbed()], components: [navRow(session, userId)] });
      }
    } catch (err) {
      console.error('[holodori] hub menu failed:', err);
      if (!i.deferred && !i.replied) await i.reply({ content: 'Could not complete that action.', ephemeral: true }).catch(() => {});
      else await interaction.editReply({ content: 'This action failed. Use Back to Hub to retry.', embeds: [], components: [navRow(session, userId)] }).catch(() => {});
    } finally { busy = false; }
  });
  collector.on('end', () => {
    interaction.editReply({ components: [] }).catch(() => {});
  });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('holodori')
    .setDescription('Holodori card center: combine, personal guesses and memories.')
    .addSubcommand(s => s.setName('hub').setDescription('Open the interactive Holodori card center.'))
    .addSubcommand(s => s.setName('combine')
      .setDescription('Consume ten 3-star cards to roll one 4-star or 5-star card.')
      .addStringOption(o => o.setName('card').setDescription('Optional exact 3-star card name to use (requires 10 copies).'))
      .addBooleanOption(o => o.setName('keep_one').setDescription('Keep at least one copy of every card (default: true).')))
    .addSubcommand(s => s.setName('guess')
      .setDescription('Personal guess (2/day JST). View public mode modifiers in /holodori hub.')
      .addStringOption(o => o.setName('mode').setDescription('Guess type (default: random).')
        .addChoices(
          { name: 'Random', value: 'random' },
          { name: 'Jacket', value: 'jacket' },
          { name: 'Song', value: 'song' },
          { name: 'Holomem', value: 'holomem' },
          { name: 'BW (Black & White Jacket)', value: 'bw' },
          { name: '30px (Tiny Jacket Crop)', value: '30px' },
          { name: 'BW + 30px (Combined Jacket)', value: 'bw30px' },
        )))
    .addSubcommand(s => s.setName('memories')
      .setDescription('Preview upcoming MEM collab recipes (release TBD).')),
  async execute(interaction) {
    const command = interaction.options.getSubcommand();
    if (command === 'hub') return hub(interaction);
    if (command === 'combine') return combine(interaction);
    if (command === 'guess') return guessManager.startPersonalGuess(interaction, interaction.options.getString('mode') || 'random');
    if (command === 'memories') return interaction.reply({ embeds: [memoryEmbed()], ephemeral: true });
  },
};
