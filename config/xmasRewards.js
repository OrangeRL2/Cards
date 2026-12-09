'use strict';
// Christmas 2026 exchange specifications; previews only, no spending.
const REWARDS = Object.freeze([
 {key:'up',label:'UP',cost:20,detail:'Choose an eligible UP (excluding 30K/50K fan UP cards).'},
 {key:'sec',label:'SEC',cost:15,requiredGroups:[[18],[16,17]],detail:'Requires Padoru 18 and either 16 or 17 in the actual exchange.'},
 {key:'signed5',label:'Signed 5★ HOLODORI',cost:15,requiredGroups:[[19],[16,17]],detail:'Requires Padoru 19 and either 16 or 17 in the actual exchange.'},
 {key:'bday',label:'BDAY',cost:15,requiredGroups:[[16,17]],detail:'Requires Padoru 16 or 17.'},
 {key:'unsigned5',label:'Unsigned 5★ HOLODORI',cost:15,requiredGroups:[[16,17]],detail:'Requires Padoru 16 or 17.'},
 {key:'hr',label:'HR',cost:15},
 {key:'our',label:'OUR',cost:12},
 {key:'ur',label:'UR',cost:10},
 {key:'sy',label:'SY',cost:8},
 {key:'p',label:'P',cost:5,maxClaims:2},
 {key:'osr',label:'OSR',cost:5,maxClaims:2},
 {key:'sr',label:'SR',cost:5,maxClaims:3},
].map(r => Object.freeze({...r,requiredGroups:Object.freeze((r.requiredGroups||[]).map(a=>Object.freeze([...a])))})));
const VOUCHER_DEADLINE_JST='2027-01-31 23:59 JST';
const getReward=key=>REWARDS.find(r=>r.key===key)||null;
module.exports={REWARDS,VOUCHER_DEADLINE_JST,getReward};
