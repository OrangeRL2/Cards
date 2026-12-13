'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { difficultyOptions } = require('../utils/guessSongHints');
const songs = JSON.parse(fs.readFileSync(process.argv[2] || path.join('images','guess','data','songs.json'), 'utf8'));
let complete = 0;
for (const song of songs) {
  const options = difficultyOptions(song);
  if (options.length === 4) complete++;
  else console.log(`${song.id} ${song.title}: ${options.length}/4 levels`);
}
console.log(`Full difficulty coverage: ${complete}/${songs.length}`);
if (complete !== songs.length) process.exitCode = 1;
