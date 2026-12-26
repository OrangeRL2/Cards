const User=require('../models/User');
const {grantCard}=require('./inventoryQueries');
async function addCardsToUser(id,cards){
 const userId=String(id),now=new Date();
 await User.updateOne({id:userId},{$setOnInsert:{id:userId}},{upsert:true}).exec();
 for(const card of cards){
 const name=String(card.name),rarity=String(card.rarity),variant=null;
 await grantCard(userId,{name,rarity,variant,count:1},{now});
 }
}
module.exports={addCardsToUser};
