'use strict';
const crypto=require('node:crypto');
const {SlashCommandBuilder,EmbedBuilder,ActionRowBuilder,ButtonBuilder,ButtonStyle,StringSelectMenuBuilder,ComponentType}=require('discord.js');
const User=require('../../models/User');
const {NUMBERED_PADORUS,PADORU_X,XMAS_X}=require('../../config/xmas2');
const {REWARDS,VOUCHER_DEADLINE_JST,getReward}=require('../../config/xmasRewards');
const COLOR=0x176b45;
const INDEX=new Map(NUMBERED_PADORUS.map(card=>[card.name,card]));
const btn=(s,a,label,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(`xmas:${s}:${a}`).setLabel(label).setStyle(style);
const row=(...b)=>new ActionRowBuilder().addComponents(...b);
const embed=(title,description)=>new EmbedBuilder().setTitle(title).setColor(COLOR).setDescription(description);
const screen=(e,components)=>({content:null,embeds:[e],components});
const back=s=>[row(btn(s,'home','Back to Christmas Hub'))];
const homeButtons=s=>[
 row(btn(s,'collection:0','My Padorus',ButtonStyle.Primary),btn(s,'rewards','Exchange Rewards',ButtonStyle.Success),btn(s,'redeem','Redeem')),
 row(btn(s,'odds','Padoru Rates'),btn(s,'mission','XMAS X Mission'),btn(s,'home','Refresh')),
];

// Collection metadata does not depend on loaded images. Count only exact
// XMAS2 numbered cards; older XMAS Padorus stay separate. Special X cards
// display separately under the virtual ??? collection.
function inventorySnapshot(doc){
 const owned=new Map(NUMBERED_PADORUS.map(c=>[c.number,{count:0,unlocked:0,locked:0}]));
 let fubuki=0,zeta=0;
 for(const card of doc?.cards||[]){
  const count=Number(card.count);
  if(!Number.isSafeInteger(count)||count<=0)continue;
  const rarity=String(card.rarity||'').trim().toUpperCase();
  const name=String(card.name||'').trim();
  if(rarity==='???'&&name===PADORU_X.name){fubuki+=count;continue;}
  if(rarity==='???'&&name===XMAS_X.name){zeta+=count;continue;}
  if(rarity!=='XMAS2'||card.variant!=null)continue;
  const entry=INDEX.get(name);
  if(!entry)continue;
  const value=owned.get(entry.number);
  value.count+=count;
  if(card.locked)value.locked+=count;
  else value.unlocked+=count;
 }
 const entries=[...owned.values()];
 return {owned,fubuki,zeta,total:entries.reduce((n,v)=>n+v.count,0),
  unlocked:entries.reduce((n,v)=>n+v.unlocked,0),distinct:entries.filter(v=>v.count>0).length,
  uniqueUnlocked:entries.filter(v=>v.unlocked>0).length};
}
async function getSnapshot(userId){
 const user=await User.findOne({id:String(userId)}).select('cards').lean().exec();
 return inventorySnapshot(user);
}
function homeView(s,data){
 return screen(embed('Christmas 2026 — Padoru Event',
  'Choose a section below. The exchange and voucher system is being prepared; **nothing in this menu consumes or awards cards yet**.')
  .addFields(
   {name:'XMAS2 Collection',value:`**${data.distinct}/20** different Padorus\n**${data.total}** copies owned (${data.unlocked} unlocked)`,inline:true},
   {name:'Special Cards (???)',value:`Padoru X2 — Fubuki: **${data.fubuki}**\nXMAS X — Zeta: **${data.zeta}**`,inline:true},
   {name:'Exchange',value:`Gift Padorus to receive a reward-selection voucher. Planned voucher deadline: **${VOUCHER_DEADLINE_JST}**.`,inline:false}
  ),homeButtons(s));
}
function collectionView(s,data,page){
 const p=page===1?1:0;
 const lines=NUMBERED_PADORUS.slice(p*10,p*10+10).map(c=>{
  const v=data.owned.get(c.number);
  return `**#${c.number}** ${c.member} — ${c.name}: **${v.count}**${v.locked?` (${v.locked} locked)`:''}`;
 });
 return screen(embed(`XMAS2 Collection — ${p+1}/2`,lines.join('\n')+
  `\n\n**Total:** ${data.total} copies · ${data.distinct}/20 different Padorus\nOld XMAS cards do not count.`),[
  row(btn(s,`collection:${p===0?1:0}`,p===0?'Next 10':'Previous 10',ButtonStyle.Primary),btn(s,'home','Back to Hub'))]);
}
function oddsView(s){
 const formatted=NUMBERED_PADORUS.map(c=>`#${c.number} ${c.member}: **${c.ratePercent}%**`);
 return screen(embed('Christmas 2026 — Padoru Rates',
  'These are the odds **within a Christmas draw**, not the chance to trigger a Christmas draw during `/pull`. Draws are not active yet.')
  .addFields(
   {name:'Padoru 1–10',value:formatted.slice(0,10).join('\n'),inline:true},
   {name:'Padoru 11–20',value:formatted.slice(10).join('\n'),inline:true},
   {name:'Special Cards',value:'**Padoru X2 (Fubuki): 0.01%**\n**XMAS X (Zeta):** Mission reward only.',inline:false}
  ),back(s));
}
function rewardSelect(s){
 return row(new StringSelectMenuBuilder().setCustomId(`xmas:${s}:rewardselect`)
  .setPlaceholder('Inspect an exchange reward')
  .addOptions(REWARDS.map(r=>({
   label:`${r.cost} Padorus → ${r.label}`.slice(0,100),value:r.key,
   description:r.maxClaims?`Maximum ${r.maxClaims} claims per player; view requirements`:'View requirements',
  }))));
}
function rewardsView(s,data){
 const lines=REWARDS.map(r=>`**${r.cost}** — ${r.label}${r.maxClaims?` (max ${r.maxClaims} claims)`:''}`);
 return screen(embed('Christmas 2026 — Exchange Rewards',
  `**Unique unlocked numbered Padorus:** ${data.uniqueUnlocked}/20.\n**Total copies:** ${data.total} (${data.unlocked} unlocked).\n\n${lines.join('\n')}\n\n`+
  'Every exchange requires **different numbered Padorus**. Each Padoru number can count only once per exchange; duplicates cannot substitute for missing numbers. Special X cards are not part of the numbered exchange pool.\n\nChoose a reward to see its special conditions.\n\n'+
  '**Preview only:** no cards are spent and no voucher is created.'),[rewardSelect(s),...back(s)]);
}
function rewardDetailView(s,data,reward){
 const missing=Math.max(0,reward.cost-data.uniqueUnlocked);
 const groups=reward.requiredGroups.map(group=>{
  const present=group.some(n=>(data.owned.get(n)?.unlocked||0)>0);
  return `${present?'Present':'Missing'}: ${group.map(n=>`Padoru ${n}`).join(' / ')}`;
 });
 const detail=reward.detail||`Choose an eligible ${reward.label} card.`;
 const required=reward.requiredGroups.length
  ? reward.requiredGroups.map(group=>group.length===1?`Padoru ${group[0]}`:`One of ${group.map(n=>`Padoru ${n}`).join(' / ')}`).join('\n')
  :'No specified numbered cards beyond the exchange cost.';
 return screen(embed(`Exchange Preview — ${reward.label}`,
  `**Cost:** ${reward.cost} different numbered Padorus (one copy per number)\n**Reward:** ${detail}\n`+
  (reward.maxClaims?`**Maximum:** ${reward.maxClaims} claims per player\n`:'')+
  `\n**Required among the submitted cards:**\n${required}\n\n`+
  `**Current unique unlocked Padorus:** ${data.uniqueUnlocked}/${reward.cost}${missing?` (need ${missing} different numbers)`: ''}`+
  (groups.length?`\n${groups.join('\n')}`:'')+
  '\n\n**Exchange is not live.** These numbers are a preliminary check, not an authorization to trade. No cards or vouchers change here.'),
  [row(btn(s,'rewards','All Rewards'),btn(s,'home','Hub'))]);
}
function redeemView(s){
 return screen(embed('Christmas 2026 — Redeem',
  'After players surrender the required Padorus to Onee-Chan, the system will issue a non-tradable, single-use reward-selection voucher.\n\n'+
  `Planned redemption deadline: **${VOUCHER_DEADLINE_JST}**.\n\n`+
  '**Not active yet.** No vouchers have been issued through this command, and redemption is not enabled.'),back(s));
}
function missionView(s,data){
 return screen(embed('Christmas 2026 — XMAS X Mission',
  '**XMAS X (Zeta)** is mission-exclusive and belongs to the **???** collection. Its artwork will be in `assets/images/XMAS2`.\n\n'+
  `Your XMAS X copies: **${data.zeta}**.\n\n`+
  'Mission conditions and distribution are not finalized. Nothing can be claimed from this menu yet.'),back(s));
}
async function display(s,userId,action,selection){
 const data=await getSnapshot(userId);
 if(action==='rewards')return rewardsView(s,data);
 if(action==='odds')return oddsView(s);
 if(action==='redeem')return redeemView(s);
 if(action==='mission')return missionView(s,data);
 if(action.startsWith('collection:'))return collectionView(s,data,Number(action.slice('collection:'.length)));
 if(action==='rewardselect'){
  const reward=getReward(selection);
  return reward?rewardDetailView(s,data,reward):rewardsView(s,data);
 }
 return homeView(s,data);
}
module.exports={
 data:new SlashCommandBuilder().setName('xmas').setDescription('Open the Christmas 2026 Padoru event hub'),
 async execute(interaction){
  await interaction.deferReply({ephemeral:true});
  const userId=String(interaction.user.id);
  const session=crypto.randomBytes(6).toString('hex');
  const prefix=`xmas:${session}:`;
  try{await interaction.editReply(await display(session,userId,'home'));}
  catch(error){
   console.error('[xmas] hub error',error);
   await interaction.editReply({content:'Could not open the Christmas hub.',embeds:[],components:[]}).catch(()=>{});
   return;
  }
  const message=await interaction.fetchReply();
  const collector=message.createMessageComponentCollector({
   time:10*60*1000,filter:c=>String(c.customId||'').startsWith(prefix),
  });
  let busy=false;
  collector.on('collect',async c=>{
   if(String(c.user.id)!==userId){
    await c.reply({content:'This Christmas menu belongs to another player.',ephemeral:true}).catch(()=>{});
    return;
   }
   if(busy){
    await c.reply({content:'An action is already processing.',ephemeral:true}).catch(()=>{});
    return;
   }
   busy=true;
   try{
    const action=c.customId.slice(prefix.length);
    const selection=c.componentType===ComponentType.StringSelect?String(c.values?.[0]||''):null;
    await c.deferUpdate();
    await interaction.editReply(await display(session,userId,action,selection));
   }catch(error){
    console.error('[xmas] interaction error',error);
    if(!c.deferred&&!c.replied)await c.reply({content:'Christmas menu error.',ephemeral:true}).catch(()=>{});
   }finally{busy=false;}
  });
  collector.on('end',()=>interaction.editReply({components:[]}).catch(()=>{}));
 },
 _inventorySnapshot:inventorySnapshot,
};
