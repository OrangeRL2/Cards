'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const hints = require('../utils/guessSongHints');
const roster = require('../config/holodoriPersonalGuess');

class FakeEmbed {
  setTitle(s) { this.title = s; return this; }
  setDescription(s) { this.description = s; return this; }
  setColor(s) { this.color = s; return this; }
}
class FakeAttachment { constructor(data, props) { this.data = data; this.props = props; } }
let time = 0, clips = 0;
const file = fs.readFileSync(path.join(root, 'jobs/guessManager.js'), 'utf8');
const fn = file.slice(file.indexOf('async function hintForRound(round) {'), file.indexOf('\nasync function handleControlMessage('));
const fakeDate = { now: () => time };
const ctx = {
  Date: fakeDate, EmbedBuilder: FakeEmbed, AttachmentBuilder: FakeAttachment,
  MAX_MUSIC_STAGE: 4, MAX_TEXT_HINTS: 3, HINT_UNLOCK_SECONDS: [10, 20, 30], HINT_COOLDOWN_MS: 2000,
  STAGE_SECONDS: { 1: 1, 2: 3, 3: 5, 4: 8 },
  generationHint: hints.generationHint, difficultyHint: hints.difficultyHint, lengthHint: hints.lengthHint,
  holo: { getData: async () => ({ songs: [] }) },
  clipMp3: async () => { clips += 1; return Buffer.from([1, 2, 3]); },
};
vm.createContext(ctx);
vm.runInContext(`${fn}\nthis.hintForRound=hintForRound;`,ctx);
const hintForRound = ctx.hintForRound;
const song = { artists: ['白上フブキ'], difficulties: [{type:'EASY',level:6},{type:'NORMAL',level:12},{type:'HARD',level:19},{type:'EXPERT',level:25}], playingSeconds:146 };
async function run() {
  assert.match(hints.generationHint(song), /Gen 1/);
  assert.ok(!hints.generationHint(song).includes('JP'));
  assert.match(hints.generationHint({artist: 'Kobo Kanaeru'}), /Gen 3/);
  assert.match(hints.generationHint({artist: 'hololive IDOL PROJECT'}), /multi-generation/);
  assert.match(hints.difficultyHint(song,()=>0), /Easy Lv 6/);
  assert.match(hints.difficultyHint(song,()=>0.99), /Expert Lv 25/);
  assert.match(hints.lengthHint(song), /146 seconds/);
  assert.equal(roster.modeHigherTierMultipliers.bw, 1.35);
  assert.equal(roster.modeHigherTierMultipliers['30px'], 1.2);
  assert.equal(roster.modeHigherTierMultipliers.bw30px, 1.75);
  assert.equal(roster.imageModes.bw30px.grayscale, true);
  assert.equal(roster.imageModes.bw30px.cropSize, 30);

  const round = {kind:'personal',mode:'jacket',startedAt:100000,lastHintAt:0,hintStage:0,meta:{song}};
  time=109999; assert.match((await hintForRound(round)).content,/Hint 1\/3 unlocks/); assert.equal(round.hintStage,0);
  time=110000; let r=await hintForRound(round); assert.match(r.embeds[0].description,/Generation/); assert.equal(round.hintStage,1);
  time=119999; assert.match((await hintForRound(round)).content,/Hint 2\/3 unlocks/);
  time=120000; r=await hintForRound(round); assert.match(r.embeds[0].description,/Chart difficulty/); assert.ok(!r.embeds[0].description.includes('masked'));
  time=130000; r=await hintForRound(round); assert.match(r.embeds[0].description,/146 seconds/); assert.equal(round.hintStage,3);
  time=131000; assert.match((await hintForRound(round)).content,/All three hints/);
  const audio = {kind:'personal',mode:'song',startedAt:100000,lastHintAt:0,meta:{musicStage:1,audioFull:Buffer.from([1]),window:5}};
  time=109999; assert.match((await hintForRound(audio)).content,/Hint 1\/3 unlocks/); assert.equal(clips,0);
  time=110000; r=await hintForRound(audio); assert.match(r.embeds[0].description,/3s/); assert.equal(clips,1);
  time=119999; assert.match((await hintForRound(audio)).content,/Hint 2\/3 unlocks/);
  time=120000; r=await hintForRound(audio); assert.match(r.embeds[0].description,/5s/);
  time=130000; r=await hintForRound(audio); assert.match(r.embeds[0].description,/8s/);
  time=140000; assert.match((await hintForRound(audio)).content,/All three hints/);
  const auto = {kind:'auto'}; assert.match((await hintForRound(auto)).content,/disabled/);
  console.log('PASS: 19 source, timer, stage, variant, and audio assertions.');
}
run().catch(err=>{ console.error(err); process.exitCode=1; });
