'use strict';
// 2026 Christmas calendar: Day 1 = December 12 JST; Day 20 = December 31 JST.
// These rewards are separate from /login and from normal Christmas bonus pulls.
const START_DAY = '2026-12-12';
const END_DAY = '2026-12-31';
const SECRET_CARD_NAME = 'New Years Card 2027';
const NORMAL_WEIGHTS = Object.freeze({ common: 60, uncommon: 30, lucky: 10 });
// Each weight is the overall percentage of ordinary (non-special-day) Advent gifts.
// Within a tier, the weights sum to that tier's probability.
const NORMAL_REWARD_WEIGHTS = Object.freeze({
  common: Object.freeze({ padoru: 25, sr: 25, fans: 10 }),
  uncommon: Object.freeze({ padoru: 10, guess: 6, osr_to_ur: 8, pulls: 6 }),
  lucky: Object.freeze({ pulls: 7.5, bday: 2, our: 0.5 }),
});
// P cards are intentionally NOT eligible for this reward.
const OSR_TO_UR_WEIGHTS = Object.freeze({ OSR: 70, SY: 25, UR: 5 });

// 50 matching scenes for ordinary gifts: [opening, punchline]. Always shown together.
// Each calendar day uses its own block of 10, so five days in a row never repeat a scene.
// Keep exactly 50 entries, or update pairFor() to match.
const PAIRS = Object.freeze([
  Object.freeze(["Onee-Chan slides a present across the table like a secret agent. 'You didn't get this from me.' The tag says 'From: Onee-Chan'.",
    "She looks at the tag. She looks at you. She eats the tag. 'What tag?'"]),
  Object.freeze(["A gift has appeared beneath the Christmas tree. So has Onee-Chan, who is stuck under it. 'Take the present! Save yourself!'",
    "You open it. A voice from under the tree: 'Is it good?! I can't see! Describe it to me!'"]),
  Object.freeze(["You hear a faint jingle of bells. It's Onee-Chan, sneaking up on you in a bell costume. This was never going to work.",
    "You open the present. Jingle. She leans in for a better look. Jingle jingle. 'Pretend I'm not here.'"]),
  Object.freeze(["Onee-Chan bursts out of a mountain of presents. 'There you are! I've been in here for two hours!'",
    "'I forgot which one was yours, so I opened a few. Don't worry, I wrapped them again.' Yours is mostly tape."]),
  Object.freeze(["A brightly wrapped box sits by the fireplace. A sign on it reads: 'NOT A TRAP'. That's exactly what a trap would say.",
    "You open it. Glitter explodes everywhere. 'I said it wasn't a trap,' says Onee-Chan. 'I never said it wasn't glitter.'"]),
  Object.freeze(["You find a present in your stocking. It is three times the size of the stocking.",
    "You ask how she got it in there. 'Christmas magic.' You ask again. 'A shoehorn.'"]),
  Object.freeze(["The lights flicker. When they come back on, there's a present in front of you and Onee-Chan is whistling at the ceiling.",
    "'Wow, a present! Who could have put that there?' Her hand is still on the light switch."]),
  Object.freeze(["Onee-Chan hands you a gift that is mostly ribbon. 'I couldn't stop. Please don't ask how much I spent on ribbon.'",
    "You unwrap. And unwrap. Eleven minutes later, you find the box. Onee-Chan is saving the ribbon for tomorrow."]),
  Object.freeze(["There's a package outside your door with a note: 'Merry Christmas! Love, Santa.' Santa has dotted every 'i' with a little heart.",
    "There's a P.S.: 'Please return the scissors, I think I wrapped them.' Santa seems to lose a lot of scissors."]),
  Object.freeze(["You find a box with your name on it, spelled wrong, crossed out, and spelled wrong again.",
    "'I practised!' says Onee-Chan, holding up a page with your name on it 200 times. All wrong. All differently."]),
  Object.freeze(["Onee-Chan announces today's present with a trumpet. She does not know how to play the trumpet.",
    "The neighbours are now awake. 'Merry Christmas to you too!' she shouts out the window."]),
  Object.freeze(["The cat is sitting on your present. Onee-Chan has been negotiating for an hour.",
    "'He wants two fish and a written apology.' She has already started on the apology."]),
  Object.freeze(["Onee-Chan built a robot to deliver your present. It rolls up to you, beeps, and drives into the wall.",
    "'He's still learning,' says Onee-Chan. The robot backs up and hits the same wall again."]),
  Object.freeze(["Your present arrives by paper plane. It is a very large paper plane. It comes in through the window.",
    "'That window was closed,' you say. 'It was,' agrees Onee-Chan."]),
  Object.freeze(["Onee-Chan hid your present so well that she had to draw herself a map.",
    "She can't find the map. Twenty minutes later, you find the present in the fridge, on top of the map."]),
  Object.freeze(["Onee-Chan bursts in, covered in snow. 'I crossed a blizzard to bring you this!'",
    "You look outside. It's sunny. Behind her, the freezer door is open."]),
  Object.freeze(["Three Padorus march in, carrying your present on their heads and singing.",
    "'Please open it,' says Onee-Chan, twitching. 'They've been singing since the 12th. They only stop when you open it.'"]),
  Object.freeze(["Onee-Chan slides your present down the stairs. Then she slides down after it.",
    "The present lands perfectly. Onee-Chan lands in the laundry. 'Ten out of ten,' says the laundry."]),
  Object.freeze(["Onee-Chan is wrapping your present right in front of you. 'Don't look! It's a surprise!'",
    "She runs out of paper halfway. The other half is a pizza flyer. 'Two surprises,' she says."]),
  Object.freeze(["Onee-Chan does a magic trick and pulls your present out of a hat.",
    "She also pulls out a sock, a receipt, and the TV remote. 'So THAT'S where that went.'"]),
  Object.freeze(["There's a present on the roof. Onee-Chan is also on the roof. 'Santa makes this look so easy!'",
    "You get the ladder. You get the present. You go back for Onee-Chan."]),
  Object.freeze(["Onee-Chan put your present on the top shelf so you couldn't peek. She can't reach it either.",
    "She climbs onto a chair, then a box, then another box. You use the stool. 'I was getting to that.'"]),
  Object.freeze(["Before you can have your present, Onee-Chan hands you a quiz. Question one: 'Who is the best Onee-Chan?'",
    "Every answer is 'Onee-Chan'. You pass. 'I knew you'd studied!'"]),
  Object.freeze(["Onee-Chan baked cookies and hid your present underneath them.",
    "There are no cookies. There are crumbs, a present, and a very full Onee-Chan. 'I had to check they were safe.'"]),
  Object.freeze(["Onee-Chan holds out two closed fists. 'Pick a hand!'",
    "You pick left. Nothing. You pick right. Nothing. 'It's behind me. It didn't fit in my hands.'"]),
  Object.freeze(["Onee-Chan has prepared a treasure hunt. The first clue says: 'It's under the sofa.'",
    "It's under the sofa. 'That was supposed to take all day,' she sighs."]),
  Object.freeze(["Onee-Chan is wearing reindeer antlers and pulling your present on a sled. Indoors.",
    "The sled has left long scratches on the floor. 'Open it quickly,' she whispers, moving the rug."]),
  Object.freeze(["Your present is ticking.",
    "Onee-Chan gasps. 'My alarm clock! I've been late all week!' She takes it out and hands you the rest."]),
  Object.freeze(["Onee-Chan gives you a present and immediately starts filming.",
    "'Do the happy face again, my thumb was on the lens.' You do the happy face four times."]),
  Object.freeze(["Onee-Chan takes a deep breath to say something beautiful about winter. She sneezes.",
    "She sneezes again. The present flies into your hands. 'I planned that,' she sniffs."]),
  Object.freeze(["Onee-Chan challenges you to rock-paper-scissors for today's present. You win.",
    "You win again. And again. 'I'm not losing on purpose,' she says, playing rock for the ninth time."]),
  Object.freeze(["Onee-Chan points at a tall tower of presents. 'Yours is the one at the bottom.'",
    "You pull it out. The tower wobbles. It holds. Onee-Chan claps. The tower falls."]),
  Object.freeze(["There's a present in the washing machine.",
    "'I wondered where I'd put that!' says Onee-Chan. It's very clean. It's also slightly smaller."]),
  Object.freeze(["Onee-Chan hands you a present wrapped in three sweaters. 'It looked cold.'",
    "Under the sweaters, it's wearing a tiny scarf. She knitted it herself. It took all week."]),
  Object.freeze(["Onee-Chan measures your present. She measures the doorway. She measures your present again.",
    "You open it in the garden. 'I've learned so much today,' she says."]),
  Object.freeze(["Onee-Chan is guarding your present with a toy sword. 'State the password!'",
    "You don't know it. Neither does she. After a long silence, she lowers the sword. 'Good enough.'"]),
  Object.freeze(["Onee-Chan puts on sunglasses. 'Your package has arrived.' It's dark out. She walks into the tree.",
    "The present is fine. The tree is fine. The sunglasses lived a short but exciting life."]),
  Object.freeze(["You find a trail of glitter leading to your present.",
    "There's another trail leading away from it, to a curtain. The curtain has feet. The feet are wearing Onee-Chan's socks."]),
  Object.freeze(["Onee-Chan has written a speech for today's present. It is eleven pages long.",
    "She reads the first line, tears up, and skips to the end. 'Anyway. Open it.'"]),
  Object.freeze(["Onee-Chan hands you a perfectly wrapped present. Sharp corners. Straight bow. No tape in sight.",
    "You look at her. She looks at the floor. 'The lady at the shop did it.'"]),
  Object.freeze(["Onee-Chan built a cardboard chimney so your present could arrive properly.",
    "The present makes it through. Onee-Chan does not. 'Go on without me,' says the chimney."]),
  Object.freeze(["Onee-Chan says today's present is invisible. She holds out an empty hand.",
    "You reach for it anyway. She's so touched that she forgets the joke and gives you the real one."]),
  Object.freeze(["Onee-Chan tells you to close your eyes. You hear tape. More tape. Something falling over. More tape.",
    "'Okay, open them!' She is taped to the present."]),
  Object.freeze(["Onee-Chan bought a label maker. Everything in the room now has a label.",
    "The present says 'PRESENT'. The cat says 'CAT'. There's one on your back. It says 'THE BEST ONE'."]),
  Object.freeze(["Onee-Chan checks the nice list. Your name is right at the top, in gold.",
    "Hers is crossed out, with a note: 'Ate the cookies.' 'That's a typo,' she says."]),
  Object.freeze(["Your present arrives in the mail with sixteen stamps on it. The sender is Onee-Chan. She lives here.",
    "'I wanted you to get mail!' It took nine days to arrive from the next room."]),
  Object.freeze(["Onee-Chan tries to juggle today's presents. There are three. She can juggle zero.",
    "You catch one. That one's yours now. The other two are in the soup."]),
  Object.freeze(["Onee-Chan asked a snowman to hand you your present. He's waiting in the living room.",
    "He was waiting in the living room. 'He did his best,' says Onee-Chan, holding a mop."]),
  Object.freeze(["Onee-Chan whispers that there's something wonderful in the box. She whispers it through a megaphone.",
    "The cat has left. The birds have left. 'OPEN IT,' she whispers."]),
  Object.freeze(["Onee-Chan is asleep on the sofa, holding today's present. There's a sticky note on her forehead: 'Take it.'",
    "You take it as quietly as you can. 'You're welcome,' she mumbles, still asleep."]),
]);
function pairFor(day, roll) {
  return PAIRS[(day % 5) * 10 + (roll % 10)];
}
// The reward code uses the lengths of these lists (10) to roll a random number. Not displayed directly.
const OPENERS = Object.freeze(PAIRS.slice(0, 10).map(pair => pair[0]));
const FLAVORS = Object.freeze(PAIRS.slice(0, 10).map(pair => pair[1]));
const SPECIAL_LINES = Object.freeze({
  eve: Object.freeze([
    "It's Christmas Eve! Onee-Chan has been preparing something special all day. The kitchen is on fire, but only a little, and your present is safe.",
    "It's a quiet Christmas Eve. Then Onee-Chan falls down the stairs carrying your present. 'I'm okay! The present is okay! Merry Christmas Eve!'",
    "Onee-Chan peeks out from behind the tree. 'Psst! Santa said I could give you this one early.' She has not spoken to Santa. She just can't wait.",
    "The stockings are hung and the presents are wrapped. So is the cat, a chair, and the TV remote. Onee-Chan got a little carried away, but this one's for you.",
    "Onee-Chan announces that she'll stay up all night to catch Santa. It is 8 PM. She is already asleep, hugging a present with your name on it.",
  ]),
  christmas: Object.freeze([
    "Onee-Chan kicks the door open at 5 AM with an enormous present. 'WAKE UP! IT'S CHRISTMAS! I'VE BEEN AWAKE SINCE THREE!'",
    "Beneath the tree waits a golden present with a card: 'For someone very special.' Below that, in smaller writing: 'It's you. Hurry up.'",
    "Onee-Chan is sitting in front of the tree with a blanket and a toy sword. 'I've been guarding your present all night. The cat got close. Open it!'",
    "The house is full of laughter, music, and one smoke alarm. In the middle of it all, Onee-Chan proudly hands you your present. 'Ignore the turkey.'",
    "It's Christmas morning! Onee-Chan is wearing a fake beard. 'Ho ho ho! I am Santa, and I have never met your Onee-Chan. She sounds amazing, though.'",
  ]),
  newyear: Object.freeze([
    "The fireworks start. Onee-Chan yells something heartfelt, but you can't hear a word of it. She laughs, gives up, and hands you the last present instead. The tag says: 'Thank you for this year.'",
    "Onee-Chan takes off the fake beard for the last time. 'I have a confession. I was Santa.' She waits for the gasps. There are none. 'You KNEW?! ...And you still came every day?'",
  ]),
});
// Comedy lines for the extra Christmas Eve / Christmas Day presents.
const EXTRA_HINTS = Object.freeze({
  eve: Object.freeze([
    "Onee-Chan counts the presents. Then she counts again. 'Huh. There's one extra. I definitely didn't forget about it. Santa did. Blame Santa.'",
    "You spot another present behind the tree. Onee-Chan slides in front of it. 'What present? That's a... festive brick.' She lasts four seconds. 'Fine! Open it!'",
    "Something rustles behind the tree. Onee-Chan crawls out with tinsel in her hair. 'Found it! I mean... oh wow, what's this? How mysterious!'",
  ]),
  christmas: Object.freeze([
    "Onee-Chan stands in front of the tree with her arms out. 'There is nothing behind me.' There is a blue present behind her. There is also a pink one.",
    "'That's everything!' says Onee-Chan. She is sitting on a blue present. Her feet are up on a pink one.",
    "Onee-Chan checks Santa's list. 'It says here you get one more.' She looks under the tree. There are two, one blue and one pink. She checks the list again, very slowly.",
  ]),
});
const EXTRA_PRELUDES = Object.freeze({
  eve: Object.freeze([
    "Onee-Chan drops the box in front of you. It's about 70% tape. 'I wrapped it myself! You may need scissors. Or a saw.'",
    "'Santa dropped this off early,' says Onee-Chan, covered in cookie crumbs. 'He also ate all the cookies. Terrible manners, that man.'",
    "Onee-Chan holds the box to her ear and shakes it hard. Something rattles. '...It was like that when I got here. Quick, open it!'",
  ]),
  christmas: Object.freeze([
    "Onee-Chan drags over two presents at once, one blue and one pink, wheezing. 'Santa said... to make two trips... I did not listen.'",
    "A blue present and a pink present sit side by side. 'I've known what's in BOTH of them for THREE WEEKS,' says Onee-Chan, vibrating. 'Do you know how hard that was?! Hurry up before I tell you!'",
    "Onee-Chan does a drumroll on the blue present and dents it. The pink one looks left out, so she dents that one too. 'There. Now it's fair.'",
  ]),
});
// Christmas Day: both colour presents share one claim. Display names are
// intentionally fixed, independent of future roster changes.
const CHRISTMAS_PRESENTS = Object.freeze({
  blue: Object.freeze({
    label: 'Blue Present', guaranteedCard: 'Fuwawa 001',
    members: Object.freeze([
      'Aki', 'Anya', 'Ayame', 'AZKi', 'Baelz', 'Bijou', 'Botan', 'Calliope', 'Choco',
      'Flare', 'Fubuki', 'Fuwawa', 'Haato', 'Hajime', "Ina'nis", 'Iofifteen', 'Iroha',
      'IRyS', 'Kaela', 'Kanade', 'Kiara', 'Kobo', 'Korone', 'Koyori', 'Kronii', 'La+', 'Lamy',
    ]),
  }),
  pink: Object.freeze({
    label: 'Pink Present', guaranteedCard: 'Mococo 001',
    members: Object.freeze([
      'Lui', 'Luna', 'Marine', 'Matsuri', 'Miko', 'Mio', 'Mococo', 'Moona', 'Nene',
      'Nerissa', 'Noel', 'Okayu', 'Ollie', 'Pekora', 'Polka', 'Raden', 'Reine', 'Ririka',
      'Risu', 'Robocosan', 'Shiori', 'Sora', 'Subaru', 'Suisei', 'Towa', 'Watame', 'Zeta',
    ]),
  }),
});
const CHRISTMAS_PRESENT_CHOICE = "She puts a hand on each. 'Blue or pink? You only get to open ONE. And no shaking them. That's MY job.'";

const SECRET_LINES = Object.freeze([
  "Onee-Chan is fast asleep under the tree, still holding the tape. There's a card tucked beneath her hand, with your name on it. Spelled correctly, this time.",
  "Onee-Chan has fallen asleep beside the empty box. There's a card stuck to the bottom of it with an unreasonable amount of tape. She really didn't want this one to get lost.",
]);
const GIF_FILES = Object.freeze({
  common: 'advent_common.gif', uncommon: 'advent_uncommon.gif', lucky: 'advent_lucky.gif',
  eve: 'advent_eve.gif', christmas: 'advent_christmas.gif', newyear: 'advent_newyear.gif',
  secret: 'advent_secret.gif', exchange: 'exchange_ticket.gif', redeem: 'redeem_present.gif', secretNight: 'advent_secret_night.gif',
});
module.exports = { START_DAY, END_DAY, SECRET_CARD_NAME, NORMAL_WEIGHTS, NORMAL_REWARD_WEIGHTS, OSR_TO_UR_WEIGHTS, PAIRS, pairFor, OPENERS, FLAVORS, SPECIAL_LINES, EXTRA_HINTS, EXTRA_PRELUDES, CHRISTMAS_PRESENTS, CHRISTMAS_PRESENT_CHOICE, SECRET_LINES, GIF_FILES };