'use strict';
// Christmas 2026 unique-numbered Padoru exchange and voucher rules.
const REWARDS = Object.freeze([
 {key:'up',label:'UP',cost:20,detail:'Choose an eligible UP card (30K/50K fan UP cards excluded).'},
 {key:'sec',label:'SEC',cost:15,requiredGroups:[[18],[16,17]],detail:'Choose any available SEC card.'},
 {key:'signed5',label:'Signed 5★ HOLODORI',cost:15,requiredGroups:[[19],[16,17]],detail:'Choose a signed 5★ HOLODORI card.'},
 {key:'bday',label:'BDAY',cost:15,requiredGroups:[[16,17]],detail:'Choose any available BDAY card.'},
 {key:'unsigned5',label:'Unsigned 5★ HOLODORI',cost:15,requiredGroups:[[16,17]],detail:'Choose an unsigned 5★ HOLODORI card.'},
 {key:'sp',label:'SP',cost:15,requiredGroups:[[15,16]],detail:'Choose any available SP card.'},
 {key:'hr',label:'HR',cost:15},
 {key:'our',label:'OUR',cost:12},
 {key:'ur',label:'UR',cost:10},
 {key:'sy',label:'SY',cost:8},
 {key:'p',label:'P',cost:5,maxClaims:2},
 {key:'osr',label:'OSR',cost:5,maxClaims:2},
 {key:'sr',label:'SR',cost:5,maxClaims:3},
].map(r => Object.freeze({...r,requiredGroups:Object.freeze((r.requiredGroups||[]).map(a=>Object.freeze([...a])))})));
const VOUCHER_DEADLINE_JST='2027-01-31 23:59 JST';
const VOUCHER_DEADLINE_AT='2027-02-01T00:00:00+09:00';
const getReward=key=>REWARDS.find(r=>r.key===key)||null;
module.exports={REWARDS,VOUCHER_DEADLINE_JST,VOUCHER_DEADLINE_AT,getReward};
