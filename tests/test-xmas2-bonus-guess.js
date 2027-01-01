'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
let normalSummons = 0;
let bonus = 2;
let rewardCount = 0;
const fakeUser = {
  findOne: () => ({ select() {return this}, lean(){return this}, exec: async()=>({holodoriBonusGuesses:bonus}) }),
  findOneAndUpdate: (filter) => ({ select(){return this},lean(){return this},exec:async()=>{
    if (filter.holodoriBonusGuesses.$gt >= bonus) return null;
    bonus -= 1; return {holodoriBonusGuesses:bonus};
  }}),
  updateOne: (_filter, update) => ({ exec:async()=>{bonus+=update.$inc.holodoriBonusGuesses} }),
};
const fakeDay = {
  init:async()=>{},
  findOne: () => ({ select(){return this},lean(){return this},exec:async()=>({summons:normalSummons}) }),
  updateOne: (_filter, update) => ({exec:async()=>{
    if (typeof update.$inc?.summons === 'number') normalSummons += update.$inc.summons;
  }}),
  findOneAndUpdate: (_filter, update) => ({lean(){return this},exec:async()=>{
    if (normalSummons >= 2) return null;
    normalSummons += update.$inc.summons; return {summons:normalSummons};
  }}),
};
class FakeEmbed {
  addFields(){return this} setFields(){return this} setTitle(){return this} setDescription(){return this} setColor(){return this}
  setTimestamp(){return this} setImage(){return this} setFooter(){return this}
}
const song = { id:'1', title:'Test Song', jacket:'fake-asset' };
const mocks = {
  'discord.js': {EmbedBuilder:FakeEmbed,AttachmentBuilder:class AttachmentBuilder{},ActionRowBuilder:class {addComponents(...b){this.components=b;return this}},ButtonBuilder:class {setCustomId(v){this.id=v;return this} setLabel(){return this} setStyle(){return this}},ButtonStyle:{},},
  '../config.json': {},
  '../models/User':fakeUser,
  '../models/GuessChallenge':{countDocuments:()=>({exec:async()=>rewardCount})},
  '../models/HolodoriPersonalGuessDay':fakeDay,
  '../utils/guessHolodoriClient': {getData:async()=>({songs:[song]}),fetchAsset:async()=>Buffer.from('x'),imageUrl:()=> 'http://example.com/image.png'},
  '../utils/guessAssets':{cropSquare:async()=>Buffer.from('x'),upscaleNearest:async b=>b,unsquishCard:async b=>b,clipMp3:async()=>Buffer.from('a'),hasFfmpeg:()=>true},
  '../utils/guessMatcher': {bestMatch:()=>({})},
  '../utils/guessSongHints': {generationHint:()=>'',difficultyHint:()=>'',lengthHint:()=>''},
  '../utils/halEvent':{},
  '../utils/localizeInteractionEmbeds':{optimizedInteractionPayload:async x=>x},
  '../utils/holodoriLoginReward':{pickHolodoriLoginReward:()=>({}),buildHolodoriImageUrl:()=>''},
};
const load = Module._load;
Module._load=function(request,parent,isMain){
  if(parent?.filename?.endsWith('/jobs/guessManager.js') && request in mocks) return mocks[request];
  return load.apply(this,arguments);
};
const G = require('../jobs/guessManager');
Module._load=load;
// answer: 'yes', 'no', 'timeout', or 'other' (another player clicks, then it expires)
function interaction(fail=false,answer='yes'){
  let prompts=0;
  let failures=fail?1:0;
  const edits=[];
  return {
    user:{id:'dummy'},guildId:'server',channelId:'channel',channel:{isTextBased:()=>true},
    deferReply:async()=>{},
    editReply:async payload=>{
      const buttons=payload.components?.[0]?.components;
      if(buttons){
        prompts++; edits.push(payload);
        return {id:'m',awaitMessageComponent:async({filter})=>{
          const click=(b,id)=>({customId:b.id,user:{id},reply:async()=>{},update:async p=>{edits.push(p)}});
          if(answer==='other'&&filter(click(buttons[0],'someone-else'))) throw new Error('accepted a click from another player');
          if(answer==='timeout'||answer==='other') throw new Error('time');
          const c=click(buttons[answer==='yes'?0:1],'dummy'); assert.equal(filter(c),true); return c;
        }};
      }
      if(payload.embeds?.length&&failures-- > 0) throw new Error('mock send failure');
      edits.push(payload);return {id:'m'};
    },
    get prompts(){return prompts},
    get edits(){return edits},
  };
}
(async()=>{
  let i=interaction(); let r=await G.startPersonalGuess(i,'jacket');
  assert.equal(r.success,true);assert.equal(normalSummons,1);assert.equal(bonus,2);
  G.activePersonalRounds.clear();
  i=interaction();r=await G.startPersonalGuess(i,'jacket');
  assert.equal(r.success,true);assert.equal(normalSummons,2);assert.equal(bonus,2);
  assert.equal(i.prompts,0); // ordinary summons never ask
  G.activePersonalRounds.clear();
  for (const answer of ['no','timeout','other']) {
    i=interaction(false,answer);r=await G.startPersonalGuess(i,'jacket');
    assert.equal(r.reason,'BONUS_NOT_CONFIRMED');assert.equal(i.prompts,1);assert.equal(bonus,2);
    assert.equal(G.activePersonalRounds.size,0);
  }
  // Reward cap reached with an ordinary summon unused still asks first.
  normalSummons=1;rewardCount=2;
  i=interaction(false,'no');r=await G.startPersonalGuess(i,'jacket');
  assert.equal(i.prompts,1);assert.equal(bonus,2);assert.equal(normalSummons,1);
  normalSummons=2;rewardCount=0;
  i=interaction();r=await G.startPersonalGuess(i,'jacket');
  assert.equal(r.success,true);assert.equal(normalSummons,2);assert.equal(bonus,1);
  G.activePersonalRounds.clear();
  rewardCount=2;
  i=interaction();r=await G.startPersonalGuess(i,'jacket');
  assert.equal(r.success,true);assert.equal(bonus,0);
  G.activePersonalRounds.clear();
  i=interaction();r=await G.startPersonalGuess(i,'jacket');
  assert.equal(r.success,false);assert.equal(r.reason,'REWARD_CAP');
  bonus=1;
  i=interaction(true);r=await G.startPersonalGuess(i,'jacket');
  assert.equal(r.success,false);assert.equal(bonus,1); // refunded after publish failed
  console.log('PASS: normal daily guesses, confirmation before bonus usage, cancel/expiry/other player spend nothing, no-bonus rejection, failed-start refund');
})().catch(err=>{console.error(err);process.exitCode=1;});
