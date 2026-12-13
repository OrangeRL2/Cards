'use strict';

// The song manifest uses vocal/artist fields, while the bot's own authoritative
// generation roster is config/oshis.js. Do not infer generation from song IDs.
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
  if (g === 'myth') return 'Gen 1';
  if (g === 'council/ promise' || g === 'council/promise' || g === 'promise' || g === 'council') return 'Gen 2';
  if (g === 'advent') return 'Gen 3';
  if (g === 'justice') return 'Gen 4';
  return String(raw || '').trim().replace(/^(?:JP|EN|ID|DEV)\s+/i, '') || null;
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
    song.singers, song.singer, song.vocalists, song.vocals,
    song.members, song.characterNames, song.characterIds,
    song.metadata?.artists, song.metadata?.performers,
    song.credits?.artists, song.credits?.performers,
  ];
  return fields.flatMap(names).filter(Boolean);
}

function matchMember(name) {
  const n = normalize(name);
  if (!n) return [];
  if (n.startsWith('member:')) return byId.has(n.slice(7)) ? [byId.get(n.slice(7))] : [];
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

function generationHint(song, rng = Math.random) {
  const namesFound = performerNames(song);
  const members = new Map();
  for (const name of namesFound) for (const member of matchMember(name)) members.set(member.id, member);
  const gens = [...new Set([...members.values()].map(m => m.gen).filter(Boolean))];
  if (gens.length) {
    const selected = gens[Math.min(gens.length - 1, Math.floor(rng() * gens.length))];
    return `At least one performer belongs to **${selected}**.`;
  }
  // Some songs have an explicit group/generation field instead of vocalist names.
  const explicit = song.generation || song.gen;
  if (typeof explicit === 'string' && generationLabel(explicit)) {
    return `A performer belongs to **${generationLabel(explicit)}**.`;
  }
  const all = namesFound.join(' ').toLowerCase();
  if (/hololive idol project|ホロライブアイドルプロジェクト|ホロライブ(?:所属|メンバー|全員)/i.test(all)) {
    return 'This is a **multi-generation group** song.';
  }
  return 'Generation is not available in this song\'s metadata.';
}

function difficultyOptions(song) {
  const source = song.difficulties || [];
  const entries = Array.isArray(source) ? source : Object.entries(source).map(([type, value]) => typeof value === 'object' ? { type, ...value } : { type, level: value });
  return entries.map(d => {
    const type = String(d.type || d.name || d.difficulty || d.mode || '').trim();
    const level = Number(d.level ?? d.difficultyLevel ?? d.value);
    if (!type || !Number.isFinite(level) || level <= 0) return null;
    return { type: type.charAt(0).toUpperCase() + type.slice(1).toLowerCase(), level };
  }).filter(Boolean);
}

function difficultyHint(song, rng = Math.random) {
  const opts = difficultyOptions(song);
  if (!opts.length) return 'No chart difficulty metadata is available for this song.';
  const chosen = opts[Math.min(opts.length - 1, Math.floor(rng() * opts.length))];
  return `One chart has difficulty **${chosen.type} Lv ${chosen.level}**.`;
}

function lengthHint(song) {
  const raw = Number(song.playingSeconds ?? song.length ?? 0);
  return Number.isFinite(raw) && raw > 0
    ? `The song is **${raw} seconds** long.`
    : 'Song length metadata is not available.';
}

module.exports = { generationHint, difficultyHint, lengthHint, generationLabel, difficultyOptions, performerNames };
