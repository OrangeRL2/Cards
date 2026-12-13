'use strict';
// Optional diagnostic. Run from your bot root: node tests/check-guess-generation-coverage.js
const fs = require('node:fs');
const path = require('node:path');
const { generationHint } = require('../utils/guessSongHints');
const source = path.join(process.cwd(), 'images', 'guess', 'data', 'songs.json');
if (!fs.existsSync(source)) {
  console.error(`Missing ${source}; run from the bot directory with local Guess data.`);
  process.exit(1);
}
const songs = JSON.parse(fs.readFileSync(source,'utf8'));
if (!Array.isArray(songs)) throw new Error('Expected a song array');
const unknown = songs.filter(s => generationHint(s).startsWith('Generation is not available'));
console.log(`Generation hint coverage: ${songs.length - unknown.length}/${songs.length} (${songs.length ? ((1-unknown.length/songs.length)*100).toFixed(1) : 0}%)`);
console.log('Sample unknown song metadata:');
for (const s of unknown.slice(0,10)) {
  const artist = s.artists || s.artist || s.artistName || s.performers || s.singers || s.characterIds || 'none';
  console.log(`  ${s.id}: ${s.title} | performer=${JSON.stringify(artist)}`);
}
