'use strict';

// Resolve song character IDs via the card manifest, then use the bot roster
// for generation labels. Never expose branch or group names in generation hints.
const OSHIS = require('../config/oshis');

const JP_ALIASES = Object.freeze({
  'ときのそら': 'sora', 'ロボ子さん': 'roboco', 'さくらみこ': 'miko',
  '星街すいせい': 'suisei', 'アキ・ローゼンタール': 'aki', '夏色まつり': 'matsuri',
  '赤井はあと': 'haato', '白上フブキ': 'fubuki', '夜空メル': 'mel',
  '湊あくあ': 'aqua', '紫咲シオン': 'shion', '百鬼あやめ': 'ayame',
  '癒月ちょこ': 'choco', '大空スバル': 'subaru', '大神ミオ': 'mio',
  '猫又おかゆ': 'okayu', '戌神ころね': 'korone', '兎田ぺこら': 'pekora',
  '不知火フレア': 'flare', '白銀ノエル': 'noel', '宝鐘マリン': 'marine',
  '天音かなた': 'kanata', '角巻わため': 'watame', '常闇トワ': 'towa',
  '姫森ルーナ': 'luna', '雪花ラミィ': 'lamy', '桃鈴ねね': 'nene',
  '獅白ぼたん': 'botan', '尾丸ポルカ': 'polka', 'ラプラス・ダークネス': 'laplus',
  '鷹嶺ルイ': 'lui', '博衣こより': 'koyori', '沙花叉クロヱ': 'chloe',
  '風真いろは': 'iroha', '火威青': 'ao', '音乃瀬奏': 'kanade',
  '一条莉々華': 'ririka', '儒烏風亭らでん': 'raden', '轟はじめ': 'hajime',
  '響咲リオナ': 'riona', '虎金妃笑虎': 'niko', '水宮枢': 'su',
  '輪堂千速': 'chihaya', '綺々羅々ヴィヴィ': 'vivi',
});

function normalize(text) {
  return String(text || '').normalize('NFKC').toLowerCase().trim();
}
function token(text) {
  return normalize(text).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
function generationLabel(raw) {
  const g = normalize(raw);
  // Intentional: do not disclose JP / EN / ID / DEV by prefix.
  const gen = g.match(/(?:^|\s)gen\s*([0-9]+)\b/i);
  if (gen) return `Gen ${gen[1]}`;
  if (g === 'myth' || g === 'regloss') return 'Gen 1';
  if (g === 'gamers' || g === 'flow glow') return 'Gen 2';
  if (g === 'holox') return 'Gen 6';
  if (g === 'council/ promise' || g === 'council/promise' || g === 'promise' || g === 'council') return 'Gen 2';
  if (g === 'advent') return 'Gen 3';
  if (g === 'justice') return 'Gen 4';
  return null;
}

const roster = OSHIS.map(o => ({
  id: normalize(o.id), label: String(o.label), gen: generationLabel(o.gen),
  ascii: token(o.label),
}));
const byId = new Map(roster.map(o => [o.id, o]));
const aliasMap = new Map(Object.entries(JP_ALIASES).map(([alias,id]) => [normalize(alias), id]));

function names(value) {
  if (Array.isArray(value)) return value.flatMap(names);
  if (!value) return [];
  if (typeof value === 'object') {
    const n = value.name || value.artistName || value.performerName || value.characterName || value.member || value.label;
    return n ? names(n) : [];
  }
  return typeof value === 'string' ? [value] : [];
}

function performerNames(song) {
  const fields = [
    song.artists, song.artist, song.artistNames, song.artistName,
    song.performers, song.performerNames, song.performer,
    song.singers, song.singer, song.vocalists, song.vocals, song.vocal,
    song.members, song.characterNames, song.characterIds,
    song.metadata?.artists, song.metadata?.performers,
    song.credits?.artists, song.credits?.performers,
  ];
  return fields.flatMap(names).filter(Boolean);
}

function matchMember(name) {
  const n = normalize(name);
  if (!n) return [];
  const alias = { robocosan: 'roboco', calliope: 'calli', "ina'nis": 'ina', 'ina-nis': 'ina', 'la+': 'laplus', 'la-': 'laplus' };
  const key = n.replace(/^member:/, '');
  if (Object.hasOwn(alias, key)) return [byId.get(alias[key])];
  if (n.startsWith('member:')) return byId.has(key) ? [byId.get(key)] : [];
  if (byId.has(n)) return [byId.get(n)];
  // Only match a romanized name on word boundaries, never substrings of other names.
  const asciiText = ` ${token(n)} `;
  const result = new Map();
  for (const m of roster) {
    if (m.ascii && (` ${m.ascii} ` === asciiText || (m.ascii.length >= 2 && asciiText.includes(` ${m.ascii} `)))) result.set(m.id, m);
  }
  for (const [alias, id] of aliasMap) {
    if (n.includes(alias) && byId.has(id)) result.set(id, byId.get(id));
  }
  return [...result.values()];
}

function songMembers(song) {
  const members = new Map();
  for (const name of performerNames(song)) for (const member of matchMember(name)) members.set(member.id, member);
  return [...members.values()];
}

function memberGeneration(name) {
  return matchMember(name)[0]?.gen || null;
}

function buildCharacterMap(cards) {
  const map = new Map();
  for (const card of cards) {
    const id = String(card.assetId || card.id || '').match(/^(\d{5})-/)?.[1];
    const name = card.member || card.character;
    if (id && name) map.set(`chr-${id}`, String(name));
  }
  return map;
}

function withSongPerformers(song, map) {
  return { ...song, characterNames: [...new Set([
    ...names(song.characterNames),
    ...(song.characterIds || []).map(id => map.get(String(id))).filter(Boolean),
  ])] };
}

function generationHint(song, rng = Math.random) {
  const gens = [...new Set(songMembers(song).map(m => m.gen).filter(Boolean))];
  if (gens.length) return gens[Math.min(gens.length - 1, Math.floor(rng() * gens.length))];
  return generationLabel(song.generation || song.gen);
}

function performerHint(song) {
  const members = songMembers(song);
  return members.length ? members.map(m => m.label).join(', ') : null;
}

function titleLengthHint(song) {
  const count = Array.from(String(song.title || '').replace(/\s/gu, '')).length;
  return `The title has **${count} characters** (excluding spaces).`;
}

function titleInitialHint(song) {
  const first = Array.from(String(song.title || '').trim())[0] || '?';
  return `The title starts with **${first.replace(/[\\*_`~|]/g, '\\$&')}**.`;
}

const CHART_TYPES = ['easy', 'normal', 'hard', 'expert'];
function difficultyOptions(song) {
  const source = song.difficulties || [];
  const entries = Array.isArray(source) ? source : Object.entries(source).map(([type, value]) => value && typeof value === 'object' ? { type, ...value } : { type, level: value });
  const levels = new Map();
  for (const d of entries) {
    if (!d || typeof d !== 'object') continue;
    const type = String(d.type || d.name || d.difficulty || d.mode || '').trim().toLowerCase();
    const level = Number(d.level ?? d.difficultyLevel ?? d.value);
    if (!CHART_TYPES.includes(type) || !Number.isInteger(level) || level <= 0) continue;
    if (levels.has(type) && levels.get(type) !== level) throw new Error(`Conflicting chart levels for ${song.id || 'song'}: ${type}`);
    levels.set(type, level);
  }
  return CHART_TYPES.filter(type => levels.has(type)).map(type => ({ type: type[0].toUpperCase() + type.slice(1), level: levels.get(type) }));
}

// Read the separate Song Meta export, without coupling the extraction pipelines.
function buildDifficultyMap(rows) {
  if (!Array.isArray(rows)) throw new Error('Expected song_meta.json to contain chart rows');
  const grouped = new Map();
  for (const row of rows) {
    const id = String(row?.music_id || '').trim().toLowerCase();
    if (!/^m\d{4}$/.test(id)) continue;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push({ type: row.difficulty, level: row.level });
  }
  return new Map([...grouped].map(([id, difficulties]) => [id, difficultyOptions({ id, difficulties })]));
}

function difficultyHint(song, rng = Math.random) {
  const opts = difficultyOptions(song);
  if (!opts.length) return 'No chart difficulty metadata is available for this song.';
  const chosen = opts[Math.min(opts.length - 1, Math.floor(rng() * opts.length))];
  return `**${chosen.type} Lv ${chosen.level}**`;
}

function lengthHint(song) {
  const raw = Number(song.playingSeconds ?? song.length ?? 0);
  return Number.isFinite(raw) && raw > 0
    ? `**${raw} seconds**`
    : 'Song length metadata is not available.';
}

module.exports = { buildDifficultyMap, generationHint, difficultyHint, lengthHint, generationLabel, difficultyOptions, performerNames, memberGeneration, buildCharacterMap, withSongPerformers, performerHint, titleLengthHint, titleInitialHint };
