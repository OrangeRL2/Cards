'use strict';

// Place in Cards/scripts. Run from bot root with no args to preview.
// Stop the bot and back up MongoDB before running with --apply.
// Only the twelve exact [SR] names below are migrated. Counts are unchanged.

const ORIGINALS = [
  'Bijou 003', 'Calli 009', 'Fubuki 008', 'Ina 004', 'Koyori 014',
  'La+ 007', 'Matsuri 008', 'Nerissa 009', 'Polka 005', 'Riona 005',
  'Ririka 006', 'Subaru 010',
];
function makeMap(fromPrevious = false) {
  return new Map(ORIGINALS.map(name => [
    fromPrevious ? name.replace(/ 0(\d\d)$/, ' 1$1') : name,
    name.replace(/ \d{3}$/, ' 101'),
  ]));
}
const MAP = makeMap();

// Rename only existing entries. Never merge a destination card; it may
// represent different art. All inventory quantities and metadata remain intact.
function migrateCards(original, map = MAP) {
  let renamed = 0, copies = 0;
  const cards = original.map(card => {
    if (card.rarity !== 'SR' || !map.has(card.name)) return card;
    if (!Number.isSafeInteger(card.count) || card.count < 0) {
      throw new Error(`Invalid count for ${card.name}`);
    }
    renamed++;
    copies += card.count;
    return { ...card, name: map.get(card.name) };
  });
  return { cards, renamed, copies };
}

function destinationClashes(users, map = MAP) {
  const targets = new Set([...map.values()].map(n => n.toLowerCase()));
  const result = new Map();
  for (const user of users) for (const card of user.cards || []) {
    const name = String(card.name || '').trim().toLowerCase();
    if (String(card.rarity || '').trim().toUpperCase() !== 'SR' || !targets.has(name)) continue;
    if (!result.has(name)) result.set(name, { name: card.name, users: new Set(), entries: 0 });
    const clash = result.get(name);
    clash.users.add(String(user.id ?? user._id));
    clash.entries++;
  }
  return [...result.values()].map(c => ({ name: c.name, users: c.users.size, entries: c.entries }));
}

async function main(argv = process.argv.slice(2)) {
  if (argv.some(x => !['--apply', '--from-previous', '--help'].includes(x))) {
    throw new Error('Unknown option. Use --help.');
  }
  if (argv.includes('--help')) {
    console.log('node scripts/rename-extremer-101-inventory.js [--apply] [--from-previous]');
    console.log('Default: dry run. --apply: all users. --from-previous: use only if the earlier 103/109/etc. migration was already applied.');
    return;
  }
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const mongoose = require('mongoose');
  const User = require('../models/User');
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI || require('../config.json').mongoUri;
  if (!uri) throw new Error('Missing MongoDB URI.');
  const apply = argv.includes('--apply');
  const map = makeMap(argv.includes('--from-previous'));
  const query = { cards: { $elemMatch: { rarity: 'SR', name: { $in: [...map.keys()] } } } };
  const plans = [];
  const summary = { users: 0, entries: 0, copies: 0 };
  console.log(apply ? 'APPLY: all users' : 'DRY RUN: all users (no writes)');
  for (const [from,to] of map) console.log(`[SR] ${from} -> ${to}`);
  try {
    await mongoose.connect(uri);
    console.log('Database:', mongoose.connection.name);
    const ids = await User.collection.distinct('_id', query);
    // Scan every inventory for destination names, including users who own
    // no old cards. Exact SR scope; case/whitespace differences also block.
    const clashes = [];
    for await (const user of User.collection.find(
      { cards: { $elemMatch: { rarity: /^\s*SR\s*$/i } } },
      { projection: { id: 1, cards: 1 } }
    )) {
      clashes.push(...destinationClashes([user], map));
    }
    if (clashes.length) {
      const totals = new Map();
      for (const c of clashes) {
        const key = c.name.trim().toLowerCase();
        const old = totals.get(key) || { name: c.name, users: 0, entries: 0 };
        old.users += c.users; old.entries += c.entries;
        totals.set(key, old);
      }
      for (const c of totals.values()) console.warn(`Existing [SR] ${c.name}: ${c.users} users, ${c.entries} entries`);
      throw new Error('Destination name already exists in MongoDB. No inventory writes made. If the migration was already completed, no further action is needed; otherwise resolve the clashes first.');
    }
    const projection = { _id: 1, id: 1, cards: 1, __v: 1, updatedAt: 1 };
    for (const _id of ids) {
      const user = await User.collection.findOne({ _id }, { projection });
      if (!user) throw new Error('User disappeared during preflight. Stop bot and retry.');
      const result = migrateCards(user.cards ?? [], map);
      if (!result.renamed) continue;
      plans.push({ user, result });
      summary.users++;
      summary.entries += result.renamed;
      summary.copies += result.copies;
      console.log(`User ${user.id}: ${result.renamed} entries, ${result.copies} copies`);
    }
    console.log('Summary:', summary);
    if (!apply || !plans.length) {
      console.log(apply ? 'Nothing to migrate.' : 'Preview complete. No database changes.');
      return;
    }
    // Snapshot affected inventories before the first write. Not a full DB backup.
    const backupDir = path.join(os.homedir(), 'oneechan-migration-backups');
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const backup = path.join(backupDir, `extremer-101-inventory-${Date.now()}-${process.pid}.json`);
    fs.writeFileSync(backup, JSON.stringify(plans.map(p => p.user), null, 2),
      { flag: 'wx', mode: 0o600 });
    console.log('Affected inventory snapshot:', backup);

    let completed = 0;
    for (const { user, result } of plans) {
      // Compare the original array as well as ordinary version/timestamp fields
      // so an unexpected inventory update cannot be silently overwritten.
      const filter = {
        _id: user._id,
        cards: user.cards,
        __v: user.__v === undefined ? { $exists: false } : user.__v,
        updatedAt: user.updatedAt === undefined ? { $exists: false } : user.updatedAt,
      };
      const write = await User.collection.updateOne(filter, {
        $set: { cards: result.cards },
        $inc: { __v: 1 },
        $currentDate: { updatedAt: true },
      });
      if (write.matchedCount !== 1) {
        throw new Error(`Inventory changed during migration for ${user.id}. ${completed} users already migrated. Stop the bot, review the snapshot before continuing; the collision guard intentionally blocks partial reruns.`);
      }
      completed++;
    }
    console.log(`Done. ${completed} users migrated; ${summary.copies} copies renamed, none added or removed.`);
  } finally {
    await mongoose.disconnect();
  }
}

module.exports = { MAP, makeMap, migrateCards, destinationClashes };
if (require.main === module) main().catch(e => { console.error(e.message); process.exitCode = 1; });
