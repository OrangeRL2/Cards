'use strict';

// Place in Cards/scripts. Default: dry run, local assets/images/COL, and
// config/fusion-items.js. --apply changes the files and the recipe.
// For an image-only mirror (e.g. OPC): --assets-only --images-dir /path/to/images

const fs = require('node:fs');
const path = require('node:path');

const MAP = new Map([['Extremer Cup 001', 'Extremer Cup 101']]);

function planAssets(imagesDir, map = MAP, allowAlreadyDone = false) {
  const dir = path.join(imagesDir, 'COL');
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const images = entries.filter(e => /\.(png|jpe?g|gif|webp)$/i.test(e.name));
  const plan = [];
  const errors = [];
  for (const [from, to] of map) {
    const matches = name => images.filter(e => path.parse(e.name).name.toLowerCase() === name.toLowerCase());
    const originals = matches(from), destinations = matches(to);
    if (originals.length > 1 || destinations.length > 1 || (originals.length && destinations.length)) {
      errors.push(`Ambiguous asset/collision: [COL] ${from} -> ${to}`); continue;
    }
    if (!originals.length && !destinations.length) { errors.push(`Missing both [COL] ${from} and ${to}`); continue; }
    const source = originals[0] || destinations[0];
    if (!source.isFile()) throw new Error(`Not a regular file: ${source.name}`);
    if (destinations.length) {
      if (!allowAlreadyDone) { errors.push(`Destination already exists without source: [COL] ${to} (expected ${from})`); continue; }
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

function planRecipe(file) {
  const original = fs.readFileSync(file, 'utf8');
  const allRecipes = require(file);
  const recipe = allRecipes.extremerCup001;
  const [from, to] = MAP.entries().next().value;
  if (!recipe || recipe.rarity !== 'COL' || ![from, to].includes(recipe.image)) {
    throw new Error('Unexpected Extremer Cup fusion output. No files changed.');
  }
  // Changing the output image changes its inventory name as well.
  // Leave the recipe key, display label and all requirements untouched.
  for (const [key, r] of Object.entries(allRecipes)) {
    const items = key === 'extremerCup001' ? (r.requires || []) : [r, ...(r.requires || [])];
    if (items.some(item => item.rarity === 'COL' && [from, to].some(name =>
      String(item.image || '').trim().toLowerCase() === name.toLowerCase()))) {
      throw new Error('Extremer Cup output is referenced in another recipe or ingredient: ' + key);
    }
  }
  // Match only the output field before the requires array.
  const block = /(\bextremerCup001\s*:\s*\{[\s\S]*?\bimage\s*:\s*)(['"])(Extremer Cup (?:001|101))\2(\s*,)/;
  const match = original.match(block);
  if (!match || match[3] !== recipe.image) throw new Error('Cannot safely find Extremer Cup output field.');
  const changed = recipe.image === from ? 1 : 0;
  const rewritten = changed ? original.replace(block, (_, prefix, quote, name, suffix) =>
    prefix + quote + to + quote + suffix
  ) : original;
  return { file, original, rewritten, changed };
}

function main(argv = process.argv.slice(2)) {
  let apply = false, assetsOnly = false;
  const root = path.resolve(__dirname, '..');
  let imagesDir = path.join(root, 'assets', 'images');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--apply') apply = true;
    else if (argv[i] === '--assets-only') assetsOnly = true;
    else if (argv[i] === '--images-dir' && argv[i+1] && !argv[i+1].startsWith('--')) imagesDir = path.resolve(argv[++i]);
    else if (argv[i] === '--help') {
      console.log('node scripts/rename-extremer-col-assets.js [--apply] [--assets-only] [--images-dir /path/to/images]');
      return;
    } else throw new Error(`Unknown or incomplete argument: ${argv[i]}`);
  }
  console.log(apply ? 'APPLY' : 'DRY RUN (no changes)');
  console.log('Image root:', imagesDir);
  const map = MAP;
  const recipe = assetsOnly ? null : planRecipe(path.join(root, 'config', 'fusion-items.js'));
  const plan = planAssets(imagesDir, map, recipe !== null && recipe.changed === 0);
  for (const p of plan) console.log(p.done ? `Already renamed: ${p.to}` : `${p.from} -> ${p.to}`);
  if (recipe) console.log(`Fusion reward: ${recipe.changed} output name to update (ingredients unchanged)`);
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

module.exports = { MAP, planAssets, planRecipe, main };
if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
