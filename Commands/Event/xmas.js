'use strict';
const crypto = require('node:crypto');
const {
  SlashCommandBuilder, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ComponentType, ModalBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const User = require('../../models/User');
const { NUMBERED_PADORUS, PADORU_X, XMAS_X } = require('../../config/xmas2');
const { REWARDS, VOUCHER_DEADLINE_JST, getReward } = require('../../config/xmasRewards');
const Xmas = require('../../utils/xmas2Exchange');
const SHOP_ITEMS = require('../../config/shop-items');
const Advent = require('../../utils/xmas2Advent');
const AdventConfig = require('../../config/xmas2Advent');
let xmasSettings = {};
try { xmasSettings = require('../../config.json'); } catch { /* optional local config */ }
const { installLocalImageTransport } = require('../../utils/localizeInteractionEmbeds');

const COLOR = 0x176b45;
// Optional, explicitly allowlisted owner testing. No debug controls appear to regular users.
function isAdventDebugUser(userId) {
  const ids = xmasSettings.xmas2AdventDebugUserIds || [];
  const configured = Array.isArray(ids) ? ids : [ids];
  const fromEnv = String(process.env.XMAS2_ADVENT_DEBUG_USER_IDS || '').split(',');
  return [...configured, ...fromEnv].some(id => String(id).trim() === String(userId));
}
const INDEX = new Map(NUMBERED_PADORUS.map(card => [card.name, card]));
// Use the actual UP shop pricing, rather than a separate Christmas price table.
const UP_SHOP_PRICES = new Map();
for (const item of Object.values(SHOP_ITEMS)) {
  if (item?.rarity !== 'UP' || !item.image) continue;
  const price = Number(item.cost);
  if (!Number.isFinite(price) || price < 0) continue;
  const oldPrice = UP_SHOP_PRICES.get(item.image);
  if (oldPrice == null || price < oldPrice) UP_SHOP_PRICES.set(item.image, price);
}
function searchOptionLabel(rewardKey, cardName) {
  if (rewardKey !== 'up') return cardName.slice(0, 100);
  const price = UP_SHOP_PRICES.get(cardName);
  const suffix = price == null ? ' — No shop price' : ` — ${price.toLocaleString('en-US')} Fans`;
  // Discord select menu labels cannot exceed 100 characters.
  return cardName.slice(0, 100 - suffix.length) + suffix;
}
const btn = (s, action, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(`xmas:${s}:${action}`).setLabel(label).setStyle(style);
const row = (...components) => new ActionRowBuilder().addComponents(...components);
const embed = (title, description) => new EmbedBuilder().setTitle(title).setColor(COLOR).setDescription(description);
const screen = (e, components) => ({ content: null, embeds: [e], components });
const back = s => [row(btn(s, 'home', 'Back to Christmas Hub'))];
const homeButtons = (s, userId) => [
  row(btn(s, 'collection:0', 'My Padorus', ButtonStyle.Primary),
    btn(s, 'rewards', 'Exchange Rewards', ButtonStyle.Success), btn(s, 'redeem', 'Redeem')),
  row(btn(s, 'odds', 'Padoru Rates'), btn(s, 'mission', 'XMAS X Mission'), btn(s, 'home', 'Refresh')),
  row(btn(s, 'advent', 'Christmas Gift Calendar', ButtonStyle.Primary)),
  ...(isAdventDebugUser(userId) ? [row(btn(s, 'adventdebug', 'Test Advent (Preview)', ButtonStyle.Secondary))] : []),
];

// Keep this collection count compatible with earlier /xmas preview versions.
function inventorySnapshot(doc) {
  const owned = new Map(NUMBERED_PADORUS.map(card => [card.number, { count: 0, unlocked: 0, locked: 0 }]));
  let fubuki = 0, zeta = 0;
  for (const card of doc?.cards || []) {
    const count = Number(card.count);
    if (!Number.isSafeInteger(count) || count <= 0) continue;
    const rarity = String(card.rarity || '').trim().toUpperCase();
    const name = String(card.name || '').trim();
    if (rarity === '???' && name === PADORU_X.name) { fubuki += count; continue; }
    if (rarity === '???' && name === XMAS_X.name) { zeta += count; continue; }
    if (rarity !== 'XMAS2' || card.variant != null) continue;
    const entry = INDEX.get(name);
    if (!entry) continue;
    const value = owned.get(entry.number);
    value.count += count;
    if (card.locked) value.locked += count;
    else value.unlocked += count;
  }
  const entries = [...owned.values()];
  return {
    owned, fubuki, zeta, total: entries.reduce((n, v) => n + v.count, 0),
    unlocked: entries.reduce((n, v) => n + v.unlocked, 0),
    distinct: entries.filter(v => v.count > 0).length,
    uniqueUnlocked: entries.filter(v => v.unlocked > 0).length,
  };
}
async function getSnapshot(userId) {
  const doc = await User.findOne({ id: String(userId) }).select('cards xmas2').lean().exec();
  const adventClaims = doc?.xmas2?.adventClaims || [];
  // Resume interrupted Event Pull credits idempotently when /xmas is opened.
  try { await Advent.ensureCredits(userId, adventClaims); }
  catch (error) { console.error('[xmas] Advent pull credit reconciliation:', error); }
  return { ...inventorySnapshot(doc), claims: doc?.xmas2?.claims || {}, tickets: Xmas.ticketsFor(doc), adventClaims };
}
const redeemed = t => Boolean(t.redeemedAt);
const unredeemed = data => data.tickets.filter(t => !redeemed(t));
const claimCount = (data, key) => Xmas.claimsFor({ xmas2: { claims: data.claims } }, key);
const claimText = (data, reward) => `${claimCount(data, reward.key)}/${Xmas.claimLimit(reward)}`;
function homeView(s, data, userId) {
  const remaining = unredeemed(data).length;
  return screen(embed('Christmas 2026 — Padoru Event',
    'Collect numbered Padorus, exchange unique numbers for reward tickets, and redeem those tickets for cards.')
    .addFields(
      { name: 'XMAS2 Collection', value: `**${data.distinct}/20** different Padorus\n**${data.total}** copies owned (${data.unlocked} unlocked)`, inline: true },
      { name: 'Special Cards (???)', value: `Padoru X2 — Fubuki: **${data.fubuki}**\nXMAS X — Zeta: **${data.zeta}**`, inline: true },
      { name: 'Reward Tickets', value: `**${remaining}** available · Redeem by **${VOUCHER_DEADLINE_JST}**.`, inline: false },
      { name: 'Christmas Gift Calendar', value: `**${data.adventClaims.length}/20** presents opened · December 12–31 (JST).` +
        (Advent.availableDays(data.adventClaims).length
          ? '\n⭐ **You still have an Advent gift to open!**' +
            (Advent.availableDays(data.adventClaims).some(day => day < Advent.calendarDay())
              ? ' Missed presents can be opened as catch-up gifts.' : '') : ''), inline: false }
    ), homeButtons(s, userId));
}
function collectionView(s, data, page) {
  const p = page === 1 ? 1 : 0;
  const lines = NUMBERED_PADORUS.slice(p * 10, p * 10 + 10).map(c => {
    const v = data.owned.get(c.number);
    return `**#${c.number}** ${c.member} — ${c.name}: **${v.count}**${v.locked ? ` (${v.locked} locked)` : ''}`;
  });
  return screen(embed(`XMAS2 Collection — ${p + 1}/2`, lines.join('\n') +
    `\n\n**Total:** ${data.total} copies · ${data.distinct}/20 different Padorus\nOld XMAS cards do not count.`), [
    row(btn(s, `collection:${p === 0 ? 1 : 0}`, p === 0 ? 'Next 10' : 'Previous 10', ButtonStyle.Primary),
      btn(s, 'home', 'Back to Hub')),
  ]);
}
function oddsView(s) {
  const formatted = NUMBERED_PADORUS.map(c => `#${c.number} ${c.member}: **${c.ratePercent}%**`);
  return screen(embed('Christmas 2026 — Padoru Rates',
    'These are the odds **within a Christmas draw**. The chance of an extra Christmas draw is controlled separately for the event.')
    .addFields(
      { name: 'Padoru 1–10', value: formatted.slice(0, 10).join('\n'), inline: true },
      { name: 'Padoru 11–20', value: formatted.slice(10).join('\n'), inline: true },
      { name: 'Special Cards', value: '**Padoru X2 (Fubuki): 0.01%**\n**XMAS X (Zeta):** Mission reward only.', inline: false }
    ), back(s));
}
function rewardSelect(s) {
  return row(new StringSelectMenuBuilder().setCustomId(`xmas:${s}:rewardselect`)
    .setPlaceholder('Choose a reward to exchange for')
    .addOptions(REWARDS.map(r => ({
      label: `${r.cost} Padorus → ${r.label}`.slice(0, 100), value: r.key,
      description: `Limit ${Xmas.claimLimit(r)} ticket(s) per player`,
    }))));
}
function rewardsView(s, data) {
  const lines = REWARDS.map(r => `**${r.cost}** — ${r.label} (claimed ${claimText(data, r)})`);
  return screen(embed('Christmas 2026 — Exchange Rewards',
    `**Unique unlocked Padorus:** ${data.uniqueUnlocked}/20 · **Total copies:** ${data.total}.\n\n` +
    `${lines.join('\n')}\n\n` +
    'Each exchange consumes **one unlocked copy of each selected number**. Repeated copies of the same Padoru do not count as additional numbers. ' +
    'Padoru X2 and XMAS X are not exchange materials.\n\n' +
    `Reward tickets can be redeemed until **${VOUCHER_DEADLINE_JST}**.` +
    (Xmas.exchangeOpen() ? '\n\nChoose a reward to begin.' : '\n\n**Exchanges are currently closed.**')),
  [rewardSelect(s), ...back(s)]);
}
function requirementLines(reward) {
  if (!reward.requiredGroups.length) return 'No additional number requirements.';
  return reward.requiredGroups.map(group => group.length === 1
    ? `Padoru ${group[0]}` : `One of ${group.map(n => `Padoru ${n}`).join(' / ')}`).join('\n');
}
function rewardDetailView(s, data, reward) {
  const missing = Math.max(0, reward.cost - data.uniqueUnlocked);
  const specialMissing = reward.requiredGroups.filter(group =>
    !group.some(n => (data.owned.get(n)?.unlocked || 0) > 0));
  const limitReached = claimCount(data, reward.key) >= Xmas.claimLimit(reward);
  const available = !limitReached && !missing && !specialMissing.length && Xmas.exchangeOpen();
  const action = btn(s, `choose:${reward.key}`, 'Select Padorus', ButtonStyle.Success).setDisabled(!available);
  return screen(embed(`Exchange — ${reward.label}`,
    `**Cost:** ${reward.cost} unique numbered Padorus\n` +
    `**Reward:** ${reward.detail || `One ${reward.label} card of your choice.`}\n` +
    `**Tickets claimed:** ${claimText(data, reward)}\n\n` +
    `**Required within surrendered cards:**\n${requirementLines(reward)}\n\n` +
    `**Unlocked unique Padorus:** ${data.uniqueUnlocked}/${reward.cost}${missing ? ` (missing ${missing})` : ''}\n` +
    (specialMissing.length ? `**Missing required numbers:** ${specialMissing.map(g => g.join(' / ')).join(', ')}\n` : '') +
    (limitReached ? '\nYou have reached this reward’s claim limit.' : !Xmas.exchangeOpen() ? '\nExchanges are closed.' :
      '\nChoose exactly the required number of different Padorus. You will be asked to confirm before any cards are spent.')),
  [row(action, btn(s, 'rewards', 'All Rewards'), btn(s, 'home', 'Hub'))]);
}
function chooseView(s, data, reward) {
  if (!Xmas.exchangeOpen()) return rewardDetailView(s, data, reward);
  const options = NUMBERED_PADORUS.filter(c => (data.owned.get(c.number)?.unlocked || 0) > 0)
    .map(c => ({ label: `#${c.number} ${c.member}`, value: String(c.number),
      description: `Owned unlocked: ${data.owned.get(c.number).unlocked}` }));
  if (options.length < reward.cost) return rewardDetailView(s, data, reward);
  const select = new StringSelectMenuBuilder().setCustomId(`xmas:${s}:padoruselect`)
    .setPlaceholder(`Choose exactly ${reward.cost} different Padorus`)
    .setMinValues(reward.cost).setMaxValues(reward.cost).addOptions(options);
  return screen(embed(`Select Padorus — ${reward.label}`,
    `Choose **${reward.cost} different numbered Padorus** to surrender.\n\n` +
    `**Special requirements:**\n${requirementLines(reward)}\n\n` +
    '**Locked cards cannot be used.** A confirmation screen will appear before the exchange.'),
  [row(select), row(btn(s, `detail:${reward.key}`, 'Cancel selection'), btn(s, 'rewards', 'All Rewards'))]);
}
function exchangeConfirmView(s, state) {
  const reward = getReward(state.exchange?.key);
  if (!reward) return screen(embed('Exchange', 'No exchange selected.'), back(s));
  return screen(embed(`Confirm Exchange — ${reward.label}`,
    `This will permanently consume **${reward.cost} Padorus**:\n` +
    state.exchange.numbers.slice().sort((a, b) => a - b).map(n => {
      const card = NUMBERED_PADORUS[n - 1]; return `#${n} ${card.member}`;
    }).join(', ') +
    `\n\nYou will receive **one ${reward.label} reward ticket**. The ticket is single-use and cannot be traded.\n\n` +
    `**Redemption deadline:** ${VOUCHER_DEADLINE_JST}.`),
  [row(btn(s, 'confirmexchange', 'Confirm — Surrender Cards', ButtonStyle.Danger),
    btn(s, `detail:${reward.key}`, 'Cancel'))]);
}
function exchangeSuccessView(s, result) {
  const view = screen(embed('Exchange Complete',
    `Consumed **${result.reward.cost}** different Padorus and issued a **${result.reward.label} ticket**.\n\n` +
    `**Ticket:** \`${result.ticket.id.slice(0, 8)}\`\n` +
    'Go to **Redeem** when you are ready to select your reward card. ' +
    `The ticket expires after **${VOUCHER_DEADLINE_JST}**.`),
  [row(btn(s, 'redeem', 'Redeem Tickets', ButtonStyle.Success), btn(s, 'rewards', 'Other Rewards'), btn(s, 'home', 'Hub'))]);
  const gif = Advent.gifUrl('exchange');
  if (gif) view.embeds[0].setImage(gif);
  return view;
}
function redeemView(s, data) {
  const active = unredeemed(data);
  const done = data.tickets.length - active.length;
  const lines = active.map(ticket => {
    const reward = getReward(ticket.category);
    return `**${reward?.label || ticket.category}** — Ticket \`${ticket.id.slice(0, 8)}\``;
  });
  const components = [];
  if (active.length) components.push(row(new StringSelectMenuBuilder()
    .setCustomId(`xmas:${s}:ticketselect`).setPlaceholder('Choose a reward ticket')
    .addOptions(active.slice(0, 25).map(t => ({
      label: `${getReward(t.category)?.label || t.category} — ${t.id.slice(0, 8)}`.slice(0, 100),
      value: t.id,
      description: 'Choose a card to redeem this ticket',
    })))));
  components.push(...back(s));
  return screen(embed('Christmas 2026 — Redeem',
    `**Available tickets:** ${active.length}\n**Already redeemed:** ${done}\n` +
    `**Deadline:** ${VOUCHER_DEADLINE_JST}\n\n` +
    (active.length ? `${lines.join('\n')}\n\nChoose a ticket to select your reward card.` :
      'You have no unredeemed reward tickets. Exchange your Padorus for tickets first.') +
    (!Xmas.deadlineOpen() ? '\n\n**The redemption period has ended.**' : '')),
  components);
}
function ticketView(s, data, ticketId) {
  const ticket = unredeemed(data).find(t => t.id === ticketId);
  if (!ticket) return redeemView(s, data);
  const reward = getReward(ticket.category);
  const available = Xmas.eligibleRewardCards(ticket.category).length;
  return screen(embed(`Redeem — ${reward?.label || ticket.category}`,
    `**Ticket:** \`${ticket.id.slice(0, 8)}\`\n` +
    `**Available cards:** ${available}\n` +
    `**Redemption deadline:** ${VOUCHER_DEADLINE_JST}\n\n` +
    (ticket.category === 'up' ? '30,000- and 50,000-Fan UP rewards are excluded.\n\n' : '') +
    'Search for the member or card name you want. You will choose the exact card from a list before confirming.\n\n' +
    '**Redeeming permanently uses this ticket.**'),
  [row(btn(s, 'searchcard', 'Find Reward Card', ButtonStyle.Primary)
    .setDisabled(!available || !Xmas.deadlineOpen()),
  btn(s, 'redeem', 'Back to Tickets'))]);
}
function searchResultsView(s, state) {
  const matches = state.search?.matches || [];
  const ticket = state.search?.ticketId;
  const reward = getReward(state.search?.category);
  const components = [];
  if (matches.length) components.push(row(new StringSelectMenuBuilder()
    .setCustomId(`xmas:${s}:cardselect`)
    .setPlaceholder('Select the exact reward card')
    .addOptions(matches.slice(0, 25).map((name, index) => ({ label: searchOptionLabel(reward?.key, name), value: String(index) })))));
  components.push(row(btn(s, 'searchcard', 'Search Again'), btn(s, 'ticketback', 'Back to Ticket')));
  return screen(embed(`Card Search — ${reward?.label || ''}`,
    `Search: **${state.search?.query || ''}**\n` +
    (matches.length ? `Found **${matches.length}** matching cards. Select one below.` : 'No matching cards. Try another name.') +
    (matches.length > 25 ? '\nOnly the first 25 are shown. Search a more specific name to narrow the results.' : '') +
    (reward?.key === 'up' ? '\n\nPrices are regular UP shop prices in Fans. Redemption spends the ticket, not Fans.' : '') +
    (ticket ? `\n\nTicket: \`${ticket.slice(0, 8)}\`` : '')),
  components);
}
function redeemConfirmView(s, state) {
  const reward = getReward(state.redemption?.category);
  if (!reward) return screen(embed('Redeem', 'No card selected.'), back(s));
  const view = screen(embed('Confirm Reward Redemption',
    `Redeem **one ${reward.label} ticket** for:\n\n` +
    `**[${Xmas.cardRarity(reward.key)}] ${state.redemption.cardName}**\n\n` +
    'The ticket will be permanently marked as redeemed, and the card will be added to your collection.\n\n' +
    'This cannot be undone.'),
  [row(btn(s, 'confirmredeem', 'Confirm Redemption', ButtonStyle.Success),
    btn(s, 'ticketback', 'Cancel'))]);
  view.embeds[0].setImage(Advent.cardImageUrl({ name: state.redemption.cardName, rarity: Xmas.cardRarity(reward.key) }));
  return view;
}
function redeemSuccessView(s, result) {
  const view = screen(embed('Reward Redeemed',
    `You received **[${result.card.rarity}] ${result.card.name}**.\n\n` +
    `Ticket \`${result.ticketId.slice(0, 8)}\` has been used. The card is now in your inventory.`),
  [row(btn(s, 'redeem', 'Other Tickets'), btn(s, 'home', 'Hub'))]);
  const gif = Advent.gifUrl('redeem');
  if (gif) view.embeds[0].setImage(gif);
  // Embed #2 displays the redeemed card, including signed HOLODORI artwork.
  view.embeds.push(embed(`[${result.card.rarity}] ${result.card.name}`, 'Your chosen reward card.')
    .setImage(Advent.cardImageUrl(result.card)));
  return view;
}

function adventCalendarView(s, data, now = new Date()) {
  const day = Advent.calendarDay(now);
  const numbered = new Set(data.adventClaims.map(c => c.day));
  const available = Advent.availableDays(data.adventClaims, now);
  const availableSet = new Set(available);
  const missed = available.filter(n => n < day);
  const openedToday = Advent.claimsToday(data.adventClaims, now);
  const grid = Array.from({ length: 20 }, (_, i) => {
    const n = i + 1;
    const status = numbered.has(n) ? '✅' : n > Advent.dayFor(now) ? '🔒' :
      !day ? '⬜' : availableSet.has(n) ? (n === day ? '🎁' : '📦') : '⏳';
    return `\`${String(n).padStart(2, '0')}\` ${status}`;
  });
  const rows = [];
  for (let i = 0; i < 20; i += 5) rows.push(grid.slice(i, i + 5).join('  '));
  const todayClaim = data.adventClaims.find(c => c.day === day);
  const finalClaim = data.adventClaims.find(c => c.day === 20);
  const footer = day ? `Today: Day ${day} · Dec ${day + 11} (JST)` :
    Advent.dayFor(now) < 1 ? 'The calendar opens December 12 at 00:00 JST.' : 'The calendar ended at 00:00 JST on January 1.';
  const controls = [];
  if (day && availableSet.has(day)) controls.push(btn(s, `adventopen:${day}`, day === 14 ? 'Choose Christmas Gift' : "Open Today's Gift", ButtonStyle.Success));
  if (day && todayClaim) controls.push(btn(s, `adventreview:${day}`, "View Today's Opened Gift", ButtonStyle.Primary));
  if (finalClaim && day !== 20) controls.push(btn(s, 'adventreview:20', 'Review Final Gift', ButtonStyle.Primary));
  const buttons = controls.length ? [row(...controls)] : [];
  if (missed.length) {
    buttons.push(row(new StringSelectMenuBuilder().setCustomId(`xmas:${s}:adventcatchup`)
      .setPlaceholder('Choose a missed present to open')
      .addOptions(missed.map(n => ({
        label: `Day ${n} — December ${n + 11}`,
        value: String(n),
        description: n === 13 ? 'Christmas Eve special' : n === 14 ? 'Christmas Day choice of Padoru 11–17' : 'Open this missed present',
      })))));
  }
  const dailyText = day ? `**Opened today:** ${openedToday}/${Advent.MAX_DAILY_CLAIMS}` : '';
  return screen(embed('Christmas 2026 — Gift Calendar',
    '**20 gifts · December 12–31, 2026**\n\n' +
    rows.join('\n') + '\n\n' +
    `**Opened:** ${numbered.size}/20\n${footer}${dailyText ? `\n${dailyText}` : ''}\n\n` +
    (Advent.dayFor(now) > 20 ? '✅ Opened · ⬜ Unclaimed · 🔒 Upcoming' :
      '✅ Opened · 🎁 Today · 📦 Catch-up available · ⏳ Daily limit reached · 🔒 Upcoming') + '\n\n' +
    'Open up to **2 gifts per JST day** when catching up. Missed gifts stay available until December 31. ' +
    'Future presents cannot be opened early.'),
    [...buttons, ...back(s)]);
}
function adventChooseView(s, targetDay = 14) {
  const options = NUMBERED_PADORUS.filter(card => card.number >= 11 && card.number <= 17);
  return screen(embed('Christmas Day — Your Choice',
    'Merry Christmas! Your special present contains **25 Event Pulls** and **one numbered Padoru of your choice**.\n\n' +
    'Choose **exactly one Padoru from #11 through #17**. The selection immediately opens this gift. ' +
    'You can only claim this day once.'), [
    row(new StringSelectMenuBuilder().setCustomId(`xmas:${s}:adventchoose:${targetDay}`)
      .setPlaceholder('Choose your Christmas Padoru')
      .addOptions(options.map(c => ({ label: `Padoru ${c.number} — ${c.member}`, value: String(c.number) })))),
    row(btn(s, 'advent', 'Back to Calendar')),
  ]);
}
function adventMessage(receipt) {
  if (['common', 'uncommon', 'lucky'].includes(receipt.tier)) return [
    AdventConfig.OPENERS[receipt.openerIndex % AdventConfig.OPENERS.length],
    AdventConfig.FLAVORS[receipt.flavorIndex % AdventConfig.FLAVORS.length],
  ].map(line => `*${line}*`).join('\n\n');
  const pool = AdventConfig.SPECIAL_LINES[receipt.tier] || AdventConfig.SPECIAL_LINES.eve;
  return `*${pool[receipt.openerIndex % pool.length]}*`;
}
function adventRewardList(receipt, secret = false) {
  const cards = receipt.day === 20 && !secret ? [] : receipt.cards;
  const lines = [];
  if (receipt.eventPulls) lines.push(`**${receipt.eventPulls} Event Pulls**`);
  if (receipt.fans) lines.push(`**${receipt.fans.toLocaleString('en-US')} Fans**`);
  for (const card of cards) lines.push(`**[${card.rarity}] ${card.name}** ×${card.count}`);
  return lines.join('\n') || 'Your wrapped present is ready.';
}
function adventRewardView(s, receipt) {
  const title = receipt.day === 13 ? 'Christmas Eve Special' :
    receipt.day === 14 ? 'Christmas Day Special' : receipt.day === 20 ? 'Final Gift of the Year' :
    `Christmas Gift ${receipt.day}/20 — ${receipt.tier[0].toUpperCase()}${receipt.tier.slice(1)}`;
  const e = embed(title, `${adventMessage(receipt)}\n\n**Your present contained:**\n${adventRewardList(receipt)}${receipt.day === 20 ? '\n\nThe party is over, but something catches your eye beneath the Christmas tree…' : ''}`)
    .setFooter({ text: `Christmas Gift ${receipt.day}/20 · December ${receipt.day + 11}` });
  const gif = Advent.gifUrl(receipt.tier);
  if (gif) e.setImage(gif);
  const cards = receipt.day === 20 ? [] : receipt.cards;
  const cardEmbeds = cards.map(card => embed(`[${card.rarity}] ${card.name}`, card.count > 1 ? `Received ×${card.count}` : 'Your present card.')
    .setImage(Advent.cardImageUrl(card)));
  const buttons = receipt.day === 20 ?
    [row(btn(s, 'adventsecret', receipt.secretRevealedAt ? 'View the Hidden Card Again' : 'Take a closer look', ButtonStyle.Success),
      btn(s, 'advent', 'Calendar'))] :
    [row(btn(s, 'advent', 'Back to Calendar'), btn(s, 'home', 'Hub'))];
  return { content: null, embeds: [e, ...cardEmbeds], components: buttons };
}
function adventSecretPreludeView(s, receipt) {
  const message = AdventConfig.SECRET_LINES[receipt.secretLineIndex % AdventConfig.SECRET_LINES.length];
  const e = embed('Something Beneath the Tree…',
    `*${message}*\n\nThe room has gone quiet, and only the Christmas tree lights remain. ` +
    'There seems to be one last card waiting in the shadows.');
  const gif = Advent.gifUrl('secret');
  if (gif) e.setImage(gif);
  return screen(e, [row(btn(s, 'adventsecretreveal', 'Turn over the card', ButtonStyle.Success),
    btn(s, 'advent', 'Calendar'))]);
}
function adventSecretView(s, receipt) {
  const secret = receipt.cards.find(c => c.name === AdventConfig.SECRET_CARD_NAME);
  if (!secret) return screen(embed('Christmas', 'The secret present could not be found.'), back(s));
  return screen(embed('One Last Surprise — Happy New Year!',
    `A forgotten card was waiting beneath the Christmas tree…\n\n` +
    `**[${secret.rarity}] ${secret.name}** ×${secret.count}`)
      .setImage(Advent.cardImageUrl(secret)),
    [row(btn(s, 'advent', 'Calendar'), btn(s, 'home', 'Hub'))]);
}


// Simulated Advent interaction flow for explicitly allowlisted testers. All claim
// data lives only in this ephemeral component collector; nothing is persisted.
function adventDebugFrame(view) {
  return { ...view,
    content: '**ADVENT DEBUG PREVIEW — No cards, Fans, tickets, or Event Pulls are awarded.**',
  };
}
function adventDebugCalendar(s, state) {
  const view = adventCalendarView(s, { adventClaims: state.claims }, state.now);
  view.embeds[0].setTitle('Advent Calendar — Debug Preview');
  view.components.push(row(new StringSelectMenuBuilder()
    .setCustomId(`xmas:${s}:debugdate`)
    .setPlaceholder('Simulated JST date (Dec 12–31)')
    .addOptions(Array.from({ length: 20 }, (_, i) => ({
      label: `December ${i + 12} — Day ${i + 1}${i + 12 === 24 ? ' (Eve)' : i + 12 === 25 ? ' (Christmas)' : i + 12 === 31 ? ' (Final)' : ''}`,
      value: String(i + 1),
      default: i + 1 === Advent.calendarDay(state.now),
    })))));
  view.components.push(row(new StringSelectMenuBuilder()
    .setCustomId(`xmas:${s}:debugtier`)
    .setPlaceholder(`Ordinary gift roll: ${state.tier}`)
    .addOptions(['random', 'common', 'uncommon', 'lucky'].map(t => ({
      label: t === 'random' ? 'Random (real rates)' : `Force ${t} for preview`, value: t,
      default: t === state.tier,
    })))));
  // A screen may already have three rows, so place reset in the normal Back row.
  const backRow = view.components.find(r => r.components.some(b => b.data?.custom_id?.endsWith(':home')));
  if (backRow && backRow.components.length < 5) backRow.addComponents(btn(s, 'debugreset', 'Reset Preview'));
  return adventDebugFrame(view);
}
function adventDebugRandom(tier) {
  if (tier === 'random') return Math.random;
  let first = true;
  const rate = { common: 0.10, uncommon: 0.75, lucky: 0.95 }[tier];
  return () => {
    if (first) { first = false; return rate; }
    return Math.random();
  };
}
async function startAdventDebugPreview(interaction, userId) {
  if (!isAdventDebugUser(userId)) {
    await interaction.reply({ content: 'Advent preview is not enabled for this account.', ephemeral: true });
    return;
  }
  const session = crypto.randomBytes(6).toString('hex');
  const prefix = `xmas:${session}:`;
  const state = { now: new Date('2026-12-12T12:00:00+09:00'), claims: [], tier: 'random' };
  await interaction.reply({ ...adventDebugCalendar(session, state), ephemeral: true });
  const reply = await interaction.fetchReply();
  const collector = reply.createMessageComponentCollector({
    time: 10 * 60 * 1000, filter: c => String(c.customId || '').startsWith(prefix),
  });
  collector.on('collect', async c => {
    if (String(c.user.id) !== userId) {
      await c.reply({ content: 'This preview belongs to another user.', ephemeral: true }).catch(() => {});
      return;
    }
    const action = c.customId.slice(prefix.length);
    const choice = c.componentType === ComponentType.StringSelect ? String(c.values?.[0] || '') : null;
    try {
      if (action === 'debugdate') {
        const day = Number(choice);
        if (Number.isInteger(day) && day >= 1 && day <= 20) {
          state.now = new Date(`2026-12-${String(day + 11).padStart(2, '0')}T12:00:00+09:00`);
        }
        await c.update(adventDebugCalendar(session, state));
        return;
      }
      if (action === 'debugtier') {
        if (['random', 'common', 'uncommon', 'lucky'].includes(choice)) state.tier = choice;
        await c.update(adventDebugCalendar(session, state));
        return;
      }
      if (action === 'debugreset') {
        state.claims = [];
        state.now = new Date('2026-12-12T12:00:00+09:00');
        state.tier = 'random';
        await c.update(adventDebugCalendar(session, state));
        return;
      }
      if (action.startsWith('adventopen:') || action.startsWith('adventchoose:') || action === 'adventcatchup') {
        const target = action === 'adventcatchup' ? Number(choice) : Number(action.split(':')[1]);
        const cardChoice = action.startsWith('adventchoose:') ? Number(choice) : null;
        const available = Advent.availableDays(state.claims, state.now);
        const existing = state.claims.find(r => r.day === target);
        if (existing) {
          await c.update(adventDebugFrame(adventRewardView(session, existing)));
          return;
        }
        if (!available.includes(target)) {
          await c.update(adventDebugFrame(errorView(session,
            'That simulated present is locked, or the two-gifts-per-day limit was reached.', 'advent')));
          return;
        }
        if (target === 14 && !(Number.isInteger(cardChoice) && cardChoice >= 11 && cardChoice <= 17)) {
          await c.update(adventDebugFrame(adventChooseView(session, target)));
          return;
        }
        const receipt = Advent.giftFor(target, cardChoice, adventDebugRandom(state.tier));
        receipt.claimedAt = new Date(state.now);
        state.claims.push(receipt);
        await c.update(adventDebugFrame(adventRewardView(session, receipt)));
        return;
      }
      if (action.startsWith('adventreview:')) {
        const day = Number(action.slice('adventreview:'.length));
        const receipt = state.claims.find(r => r.day === day);
        await c.update(receipt ? adventDebugFrame(adventRewardView(session, receipt)) : adventDebugCalendar(session, state));
        return;
      }
      if (action === 'adventsecret' || action === 'adventsecretreveal') {
        const receipt = state.claims.find(r => r.day === 20);
        if (!receipt) {
          await c.update(adventDebugFrame(errorView(session, 'Open the final simulated gift first.', 'advent')));
          return;
        }
        if (action === 'adventsecret' && !receipt.secretRevealedAt) {
          await c.update(adventDebugFrame(adventSecretPreludeView(session, receipt)));
          return;
        }
        receipt.secretRevealedAt = receipt.secretRevealedAt || new Date(state.now);
        await c.update(adventDebugFrame(adventSecretView(session, receipt)));
        return;
      }
      await c.update(adventDebugCalendar(session, state));
    } catch (error) {
      console.error('[xmas] Advent debug preview error:', error);
      if (!c.deferred && !c.replied) {
        await c.reply({ content: 'Debug preview encountered an error; the real calendar was not modified.', ephemeral: true }).catch(() => {});
      }
    }
  });
  collector.on('end', () => interaction.editReply({ components: [] }).catch(() => {}));
}

function missionView(s, data) {
  return screen(embed('Christmas 2026 — XMAS X Mission',
    '**XMAS X (Zeta)** is a special Christmas mission reward in the **???** collection.\n\n' +
    `**XMAS X copies owned:** ${data.zeta}.`), back(s));
}
function errorView(s, message, action = 'rewards') {
  return screen(embed('Christmas', message), [row(btn(s, action, 'Back'), btn(s, 'home', 'Hub'))]);
}

async function display(s, userId, action, selection, state) {
  const data = await getSnapshot(userId);
  if (action === 'advent') return adventCalendarView(s, data);
  if (action.startsWith('adventreview:')) {
    const receipt = data.adventClaims.find(r => r.day === Number(action.slice('adventreview:'.length)));
    return receipt ? adventRewardView(s, receipt) : adventCalendarView(s, data);
  }
  if (action === 'rewards') return rewardsView(s, data);
  if (action === 'odds') return oddsView(s);
  if (action === 'redeem') return redeemView(s, data);
  if (action === 'mission') return missionView(s, data);
  if (action.startsWith('collection:')) return collectionView(s, data, Number(action.slice(11)));
  if (action === 'rewardselect') {
    const reward = getReward(selection);
    return reward ? rewardDetailView(s, data, reward) : rewardsView(s, data);
  }
  if (action.startsWith('detail:')) {
    const reward = getReward(action.slice(7));
    return reward ? rewardDetailView(s, data, reward) : rewardsView(s, data);
  }
  if (action.startsWith('choose:')) {
    const reward = getReward(action.slice(7));
    if (!reward) return rewardsView(s, data);
    state.exchange = { key: reward.key, numbers: [] };
    return chooseView(s, data, reward);
  }
  if (action === 'padoruselect') {
    const reward = getReward(state.exchange?.key);
    if (!reward) return rewardsView(s, data);
    const numbers = (selection || []).map(Number);
    const error = Xmas.validateNumbers(reward, numbers);
    if (error) return errorView(s, error, `choose:${reward.key}`);
    if (numbers.some(n => (data.owned.get(n)?.unlocked || 0) <= 0)) {
      return errorView(s, 'A selected Padoru is no longer available or is locked.', `choose:${reward.key}`);
    }
    state.exchange = { key: reward.key, numbers };
    return exchangeConfirmView(s, state);
  }
  if (action === 'ticketselect') {
    if (!unredeemed(data).some(t => t.id === selection)) return redeemView(s, data);
    state.ticketId = selection;
    state.search = null;
    state.redemption = null;
    return ticketView(s, data, state.ticketId);
  }
  if (action === 'ticketback') return ticketView(s, data, state.ticketId);
  if (action === 'cardselect') {
    const index = Number(selection);
    const name = state.search?.matches?.[index];
    const ticket = unredeemed(data).find(t => t.id === state.ticketId);
    if (!name || !ticket || state.search.ticketId !== ticket.id ||
        !Xmas.eligibleRewardCards(ticket.category).includes(name)) return redeemView(s, data);
    state.redemption = { ticketId: ticket.id, category: ticket.category, cardName: name };
    return redeemConfirmView(s, state);
  }
  return homeView(s, data, userId);
}

module.exports = {
  data: new SlashCommandBuilder().setName('xmas').setDescription('Open the Christmas 2026 Padoru event hub'),
  async execute(interaction) {
    // Public event hub; only the invoking player can use its interactive controls.
    installLocalImageTransport(interaction);
    await interaction.deferReply();
    const userId = String(interaction.user.id);
    const session = crypto.randomBytes(6).toString('hex');
    const prefix = `xmas:${session}:`;
    const state = { exchange: null, ticketId: null, search: null, redemption: null };
    try { await interaction.editReply(await display(session, userId, 'home', null, state)); }
    catch (error) {
      console.error('[xmas] hub error', error);
      await interaction.editReply({ content: 'Could not open the Christmas hub.', embeds: [], components: [] }).catch(() => {});
      return;
    }
    const message = await interaction.fetchReply();
    const collector = message.createMessageComponentCollector({
      time: 10 * 60 * 1000, filter: c => String(c.customId || '').startsWith(prefix),
    });
    let busy = false;
    collector.on('collect', async c => {
      if (String(c.user.id) !== userId) {
        await c.reply({ content: 'This Christmas menu belongs to another player.', ephemeral: true }).catch(() => {});
        return;
      }
      if (busy) {
        await c.reply({ content: 'An action is already processing.', ephemeral: true }).catch(() => {});
        return;
      }
      busy = true;
      let mutationCompleted = false;
      try {
        const action = c.customId.slice(prefix.length);
        const selection = c.componentType === ComponentType.StringSelect ?
          ((action === 'padoruselect') ? (c.values || []) : String(c.values?.[0] || '')) : null;

        if (action === 'searchcard') {
          const data = await getSnapshot(userId);
          const ticket = unredeemed(data).find(t => t.id === state.ticketId);
          if (!ticket || !Xmas.deadlineOpen()) {
            await c.deferUpdate();
            await interaction.editReply(redeemView(session, data));
            return;
          }
          const modalId = `${prefix}modal:${crypto.randomBytes(3).toString('hex')}`;
          const modal = new ModalBuilder().setCustomId(modalId).setTitle('Search Christmas Reward Cards')
            .addComponents(row(new TextInputBuilder()
              .setCustomId('cardquery').setLabel('Member name or card name')
              .setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(100)));
          await c.showModal(modal);
          const m = await c.awaitModalSubmit({
            filter: i => i.user.id === userId && i.customId === modalId,
            time: 2 * 60 * 1000,
          }).catch(() => null);
          if (!m) return;
          const query = m.fields.getTextInputValue('cardquery').trim();
          state.search = {
            ticketId: ticket.id, category: ticket.category, query,
            matches: Xmas.searchRewardCards(ticket.category, query),
          };
          await m.update(searchResultsView(session, state));
          return;
        }
        if (action === 'adventdebug') {
          await startAdventDebugPreview(c, userId);
          return;
        }
        await c.deferUpdate();
        if (action.startsWith('adventopen:') || action.startsWith('adventchoose:') || action === 'adventcatchup') {
          const targetDay = action === 'adventcatchup' ? Number(selection) : Number(action.split(':')[1]);
          const choice = action.startsWith('adventchoose:') ? Number(selection) : null;
          const result = await Advent.claim(userId, choice, { targetDay });
          if (result.ok) {
            mutationCompleted = true;
            await interaction.editReply(adventRewardView(session, result.receipt));
          } else if (result.choiceRequired) {
            await interaction.editReply(adventChooseView(session, result.day));
          } else {
            await interaction.editReply(errorView(session, result.message, 'advent'));
          }
          return;
        }
        if (action === 'adventsecret' || action === 'adventsecretreveal') {
          const receipts = await Advent.read(userId);
          const receipt = receipts.find(r => r.day === 20);
          if (!receipt) {
            await interaction.editReply(errorView(session, 'The final gift was not claimed.', 'advent'));
          } else if (action === 'adventsecret' && !receipt.secretRevealedAt) {
            await interaction.editReply(adventSecretPreludeView(session, receipt));
          } else {
            const result = receipt.secretRevealedAt ? { ok: true, receipt } : await Advent.revealSecret(userId);
            await interaction.editReply(result.ok ? adventSecretView(session, result.receipt) :
              errorView(session, 'The final gift was not available.', 'advent'));
          }
          return;
        }
        if (action === 'confirmexchange') {
          const reward = getReward(state.exchange?.key);
          if (!reward || !state.exchange?.numbers.length) {
            await interaction.editReply(errorView(session, 'No exchange was selected.'));
            return;
          }
          const result = await Xmas.exchange(userId, reward.key, state.exchange.numbers);
          state.exchange = null;
          if (result.ok) {
            mutationCompleted = true;
            await interaction.editReply(exchangeSuccessView(session, result));
          } else await interaction.editReply(errorView(session, result.message));
          return;
        }
        if (action === 'confirmredeem') {
          if (!state.redemption) {
            await interaction.editReply(errorView(session, 'No reward card was selected.', 'redeem'));
            return;
          }
          const { ticketId, cardName } = state.redemption;
          const result = await Xmas.redeem(userId, ticketId, cardName);
          state.redemption = null;
          if (result.ok) {
            mutationCompleted = true;
            await interaction.editReply(redeemSuccessView(session, result));
          } else await interaction.editReply(errorView(session, result.message, 'redeem'));
          return;
        }
        await interaction.editReply(await display(session, userId, action, selection, state));
      } catch (error) {
        console.error('[xmas] interaction error', error);
        const messageText = mutationCompleted
          ? 'The claim or transaction may have succeeded, but its confirmation could not be shown. Check the Christmas Calendar, your tickets, or your inventory before trying again.'
          : 'Christmas menu error. Please check your Calendar and inventory before retrying.';
        if (!c.deferred && !c.replied) await c.reply({ content: messageText, ephemeral: true }).catch(() => {});
        else await interaction.editReply(errorView(session, messageText, 'home')).catch(() => {});
      } finally { busy = false; }
    });
    collector.on('end', () => interaction.editReply({ components: [] }).catch(() => {}));
  },
  _inventorySnapshot: inventorySnapshot,
};
