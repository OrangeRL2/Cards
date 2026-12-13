'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const hints = require('../utils/guessSongHints');
const roster = require('../config/holodoriPersonalGuess');
const { expandCrop, cropSquare } = require('../utils/guessAssets');
const sharp = require('sharp');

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
  ...hints, expandCrop,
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
  assert.equal(hints.generationHint({artist: 'hololive IDOL PROJECT'}), null);
  for (const [name,gen] of Object.entries({Mio:2,Okayu:2,Korone:2,Fubuki:1,Moona:1,Calliope:1,Kanade:1,Koyori:6,IRyS:2,Bijou:3,Elizabeth:4,Vivi:2,Suisei:0,Robocosan:0,"Ina'nis":1,"La+":6})) assert.equal(hints.memberGeneration(name), `Gen ${gen}`);
  const img = await sharp({create:{width:512,height:512,channels:3,background:{r:255,g:0,b:0}}}).png().toBuffer();
  const region = {};
  await cropSquare(img,{size:30,grayscale:true,region});
  const expanded = await expandCrop(img,region);
  const pixels = await sharp(expanded).raw().toBuffer({resolveWithObject:true});
  assert.equal(pixels.info.width,250);
  assert.equal(pixels.data[0],pixels.data[1]);
  assert.equal(pixels.data[1],pixels.data[2]);
  assert.match(hints.difficultyHint(song,()=>0), /Easy Lv 6/);
  assert.match(hints.difficultyHint(song,()=>0.99), /Expert Lv 25/);
  assert.match(hints.difficultyHint(song,()=>0.25), /Normal Lv 12/);
  assert.match(hints.difficultyHint(song,()=>0.50), /Hard Lv 19/);
  const rows = song.difficulties.map(d => ({music_id:'m0106',difficulty:d.type,level:d.level}));
  assert.deepEqual(hints.buildDifficultyMap(rows).get('m0106'), hints.difficultyOptions(song));
  assert.equal(hints.buildDifficultyMap([...rows,rows[0]]).get('m0106').length,4);
  assert.match(hints.lengthHint(song), /146 seconds/);
  assert.equal(roster.modeHigherTierMultipliers.bw, 1.35);
  assert.equal(roster.modeHigherTierMultipliers['30px'], 1.2);
  assert.equal(roster.modeHigherTierMultipliers.bw30px, 1.75);
  assert.equal(roster.imageModes.bw30px.grayscale, true);
  assert.equal(roster.imageModes.bw30px.cropSize, 30);

  const round = {kind:'personal',mode:'jacket',startedAt:100000,lastHintAt:0,hintStage:0,meta:{song,hintSource:img,hintRegion:region}};
  time=109999; assert.match((await hintForRound(round)).content,/Hint 1\/3 unlocks/); assert.equal(round.hintStage,0);
  time=110000; let r=await hintForRound(round); assert.match(r.embeds[0].description,/Generation/); assert.equal(round.hintStage,1);
  time=119999; assert.match((await hintForRound(round)).content,/Hint 2\/3 unlocks/);
  time=120000; r=await hintForRound(round); assert.match(r.embeds[0].description,/Chart difficulty/); assert.ok(!r.embeds[0].description.includes('masked'));
  time=130000; r=await hintForRound(round); assert.match(r.embeds[0].description,/146 seconds/); assert.equal(r.files,undefined); assert.match(r.embeds[0].description,new RegExp(round.meta.randomDifficultyHint.replace(/\*/g, "\\*"))); assert.equal(round.hintStage,3);
  time=131000; assert.match((await hintForRound(round)).content,/All three hints/);
  const audio = {kind:'personal',mode:'song',startedAt:100000,lastHintAt:0,meta:{musicStage:1,audioFull:Buffer.from([1]),window:5}};
  time=109999; assert.match((await hintForRound(audio)).content,/Hint 1\/3 unlocks/); assert.equal(clips,0);
  time=110000; r=await hintForRound(audio); assert.match(r.embeds[0].description,/3s/); assert.equal(clips,1);
  time=119999; assert.match((await hintForRound(audio)).content,/Hint 2\/3 unlocks/);
  time=120000; r=await hintForRound(audio); assert.match(r.embeds[0].description,/5s/);
  time=130000; r=await hintForRound(audio); assert.match(r.embeds[0].description,/8s/);
  time=140000; assert.match((await hintForRound(audio)).content,/All three hints/);
  const group = {kind:'personal',mode:'jacket',startedAt:100000,lastHintAt:0,hintStage:0,meta:{song:{title:'Shiny Smily Story',characterIds:[],playingSeconds:100}}};
  time=110000; r=await hintForRound(group); assert.match(r.embeds[0].description,/Generation.*Unavailable/);
  time=120000; r=await hintForRound(group); assert.match(r.embeds[0].description,/No chart difficulty metadata/);
  time=130000; r=await hintForRound(group); assert.match(r.embeds[0].description,/100 seconds/);
  const member = {kind:'personal',mode:'holomem',answerName:'Mio',startedAt:100000,lastHintAt:0,hintStage:0,meta:{rarity:5,hintSource:img,hintRegion:region}};
  time=110000; r=await hintForRound(member); assert.match(r.embeds[0].description,/★★★★★/);
  time=120000; r=await hintForRound(member); assert.match(r.embeds[0].description,/Gen 2/); assert.ok(!r.embeds[0].description.includes('Gamers'));
  time=130000; r=await hintForRound(member); assert.match(r.embeds[0].description,/Larger card crop/); assert.equal(r.files.length,1);
  const auto = {kind:'auto'}; assert.match((await hintForRound(auto)).content,/disabled/);
  console.log('PASS: generation aliases, timers, image expansion, metadata fallbacks, audio stages, and automatic hint lock.');
}
run().catch(err=>{ console.error(err); process.exitCode=1; });
