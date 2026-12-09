'use strict';
// Christmas 2026 Padoru catalog. Padoru numbers are the exact artwork stems
// under assets/images/XMAS2 (e.g., Padoru 1.png).
// This is metadata only. The event roll and exchange commands are not active yet.
const NUMBERED_PADORUS = Object.freeze([
  ['Raden', 7.7],
  ['Vivi', 7.7],
  ['Kaela', 7.7],
  ['Risu', 7.7],
  ['Kobo', 7.2],
  ['Fuwawa', 7.2],
  ['Mococo', 7.2],
  ['Iroha', 7.2],
  ['Koyori', 7.2],
  ['AZKi', 7.2],
  ['Ina', 6],
  ['Watame', 5],
  ['Ayame', 5],
  ['IRyS', 4],
  ['Kronii', 3],
  ['Fauna', 1.2],
  ['Marine', 1.2],
  ['Pekora', 0.27],
  ['Miko', 0.27],
  ['Mio', 0.05],
].map(([member, ratePercent], i) => Object.freeze({
  number: i + 1,
  name: `Padoru ${i + 1}`,
  member,
  rarity: 'XMAS2',
  ratePercent,
})));

// The existing Padoru X is a different card and must remain untouched.
// Christmas 2026 Fubuki is Padoru X2 (???, artwork in XMAS2).
// XMAS X (Zeta) is mission-exclusive and stays under ??? with artwork in XMAS2.
const PADORU_X = Object.freeze({ name: 'Padoru X2', member: 'Fubuki', rarity: '???', artRarity: 'XMAS2', ratePercent: 0.01 });
const XMAS_X = Object.freeze({ name: 'XMAS X', member: 'Zeta', rarity: '???', artRarity: 'XMAS2', missionOnly: true });

module.exports = { NUMBERED_PADORUS, PADORU_X, XMAS_X };
