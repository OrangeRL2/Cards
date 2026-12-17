'use strict';

// Place in Cards/scripts. Default: dry run, local assets/images/SR, and
// config/fusion-items.js. --apply changes the files and the recipe.
// For an image-only mirror (e.g. OPC): --assets-only --images-dir /path/to/images

const fs = require('node:fs');
const path = require('node:path');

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

function planAssets(imagesDir, map = MAP, allowAlreadyDone = false) {
  const dir = path.join(imagesDir, 'SR');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const images = entries.filter(e => /\.(png|jpe?g|gif|webp)$/i.test(e.name));
  const plan = [];
  const errors = [];
  for (const [from, to] of map) {
    const matches = name => images.filter(e => path.parse(e.name).name.toLowerCase() === name.toLowerCase());
    const originals = matches(from), destinations = matches(to);
    if (originals.length > 1 || destinations.length > 1 || (originals.length && destinations.length)) {
      errors.push(`Ambiguous asset/collision: [SR] ${from} -> ${to}`); continue;
    }
    if (!originals.length && !destinations.length) { errors.push(`Missing both [SR] ${from} and ${to}`); continue; }
    const source = originals[0] || destinations[0];
    if (!source.isFile()) throw new Error(`Not a regular file: ${source.name}`);
    if (destinations.length) {
      if (!allowAlreadyDone) { errors.push(`Destination already exists without source: [SR] ${to} (expected ${from})`); continue; }
      if (path.parse(source.name).name !== to) throw new Error(`Unexpected target capitalization: ${source.name}`);
      plan.push({ done: true, to: path.join(dir, source.name) });
      continue;
    }
    const dst = path.join(dir, to + path.extname(source.name));
    plan.push({ done: false, from: path.join(dir, source.name), to: dst });
  }
  if (errors.length) throw new Error(errors.join('\n') + '\nNo files changed.');
  return plan;
}

function planRecipe(file, map = MAP) {
  const original = fs.readFileSync(file, 'utf8');
  // Restrict edits to the Extremer Cup requires array, not other recipes.
  const block = /(\bextremerCup001\s*:\s*\{[\s\S]*?\brequires\s*:\s*\[)([\s\S]*?)(\])/;
  const match = original.match(block);
  if (!match) throw new Error('Cannot find extremerCup001 requires array in fusion-items.js.');
  const allRecipes = require(file);
  const recipe = allRecipes.extremerCup001;
  const targets = new Set([...map.values()].map(n => n.toLowerCase()));
  const otherClashes = Object.entries(allRecipes).filter(([key,r]) =>
    key !== 'extremerCup001' && [r, ...(r.requires || [])].some(item =>
      item.rarity === 'SR' && targets.has(String(item.image || '').trim().toLowerCase())
    )).map(([key]) => key);
  if (otherClashes.length) throw new Error('Destination names already referenced by other SR fusion recipes: ' + otherClashes.join(', '));
  if (!recipe || !Array.isArray(recipe.requires) || recipe.requires.length !== map.size ||
      recipe.requires.some(r => r.rarity !== 'SR' || r.count !== 1) ||
      [...map].some(([a,b]) => recipe.requires.filter(r => r.image === a || r.image === b).length !== 1)) {
    throw new Error('Extremer Cup recipe differs from expected 12 one-copy SR requirements. Review it manually. No files changed.');
  }
  const reverse = new Set(map.values());
  let changed = 0;
  const body = match[2].replace(/(\bimage\s*:\s*)(['"])([^'"]+)\2/g, (whole, prefix, quote, name) => {
    if (reverse.has(name) || !map.has(name)) return whole;
    changed++;
    return prefix + quote + map.get(name) + quote;
  });
  const expected = recipe.requires.filter(r => map.has(r.image)).length;
  if (changed !== expected) throw new Error('Cannot safely rewrite all ingredient names.');
  const rewritten = original.slice(0, match.index) + match[1] + body + match[3] + original.slice(match.index + match[0].length);
  return { file, original, rewritten, changed };
}

function main(argv = process.argv.slice(2)) {
  let apply = false, assetsOnly = false, fromPrevious = false;
  const root = path.resolve(__dirname, '..');
  let imagesDir = path.join(root, 'assets', 'images');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') apply = true;
    else if (argv[i] === '--assets-only') assetsOnly = true;
    else if (argv[i] === '--from-previous') fromPrevious = true;
    else if (argv[i] === '--images-dir' && argv[i+1] && !argv[i+1].startsWith('--')) imagesDir = path.resolve(argv[++i]);
    else if (argv[i] === '--help') {
      console.log('node scripts/rename-extremer-101-assets.js [--apply] [--assets-only] [--images-dir /path/to/images] [--from-previous]');
      return;
    } else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  console.log(apply ? 'APPLY' : 'DRY RUN (no changes)');
  console.log('Image root:', imagesDir);
  const map = makeMap(fromPrevious);
  const recipe = assetsOnly ? null : planRecipe(path.join(root, 'config', 'fusion-items.js'), map);
  const plan = planAssets(imagesDir, map, recipe !== null && recipe.changed === 0);
  for (const p of plan) console.log(p.done ? `Already renamed: ${p.to}` : `${p.from} -> ${p.to}`);
  if (recipe) console.log(`Fusion recipe: ${recipe.changed} names to update (count stays 1)`);
  if (!apply) return;

  // Reserve destinations without ever overwriting an existing image.
  // Hard-link then unlink preserves bytes, permissions and timestamps. Both
  // are files in the same directory. If interrupted, both names are flagged.
  // Roll back completed renames on ordinary errors.
  const completed = [];
  let temp;
  try {
    if (recipe?.changed) {
      if (fs.readFileSync(recipe.file, 'utf8') !== recipe.original) throw new Error('Recipe changed after preflight.');
      temp = recipe.file + `.extremer-${process.pid}.tmp`;
      fs.writeFileSync(temp, recipe.rewritten, { flag: 'wx', mode: fs.statSync(recipe.file).mode & 0o777 });
    }
    for (const p of plan.filter(p => !p.done)) {
      fs.linkSync(p.from, p.to);
      try { fs.unlinkSync(p.from); }
      catch (e) { fs.unlinkSync(p.to); throw e; }
      completed.push(p);
    }
    if (temp) {
      if (fs.readFileSync(recipe.file, 'utf8') !== recipe.original) throw new Error('Recipe changed after preflight.');
      fs.renameSync(temp, recipe.file);
      temp = undefined;
    }
  } catch (e) {
    for (const p of completed.reverse()) {
      try { fs.linkSync(p.to, p.from); fs.unlinkSync(p.to); }
      catch (rollback) { console.error('Rollback failed:', p.to, rollback.message); }
    }
    if (temp && fs.existsSync(temp)) fs.unlinkSync(temp);
    throw e;
  }
  console.log(`Done: ${completed.length} image files renamed; ${recipe?.changed ?? 0} recipe entries updated.`);
}

module.exports = { MAP, makeMap, planAssets, planRecipe, main };
if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
