// Run from bot root, or pass explicit manifest paths.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const h = require('../utils/guessSongHints');
const songs = JSON.parse(fs.readFileSync(process.argv[2] || path.join('images','guess','data','songs.json'),'utf8'));
const cards = JSON.parse(fs.readFileSync(process.argv[3] || path.join('images','guess','data','cards.json'),'utf8'));
const map = h.buildCharacterMap(cards);
let covered = 0;
for (const raw of songs) {
  const song = h.withSongPerformers(raw,map);
  for (const id of song.characterIds || []) assert.ok(map.has(id) && h.memberGeneration(map.get(id)), `${song.id}: unresolved ${id}`);
  const gen = h.generationHint(song);
  if (gen) { assert.match(gen,/^Gen [0-6]$/); assert.ok(h.performerHint(song) || song.generation || song.gen); covered++; }
  else { assert.equal(gen,null); }
}
for (const card of cards) assert.match(h.memberGeneration(card.member),/^Gen [0-6]$/,card.member);
console.log(`Generation: ${covered}/${songs.length}; unavailable generation: ${songs.length-covered}; card generations: ${cards.length}/${cards.length}; mapped characters: ${map.size}`);
