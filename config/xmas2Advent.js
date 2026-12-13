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

const OPENERS = Object.freeze([
  "Onee-Chan slides a carefully wrapped present across the table. 'Go on, it's yours!'",
  "A little gift has appeared beneath the Christmas tree. There's a tag with your name on it.",
  'You hear a faint jingle of bells. When you turn around, a present is sitting right behind you.',
  "Onee-Chan emerges from behind a mountain of presents. 'Ah, there you are! I've been looking for you!'",
  'A brightly wrapped box sits by the fireplace, seemingly waiting for someone to notice it.',
  'You find a present tucked away in your stocking. How did something this big even fit inside?',
  "The Christmas tree lights flicker for a moment, illuminating a present that definitely wasn't there before.",
  "Onee-Chan hands you a gift with a suspiciously large ribbon. 'Don't shake it too hard, okay?'",
  "A little package has been left outside your door, accompanied by a handwritten note: 'Merry Christmas!'",
  'While searching through the presents, you discover a box with your name written in rather messy handwriting.',
]);
const FLAVORS = Object.freeze([
  'The wrapping paper comes away, revealing a little something to brighten your winter.',
  'Onee-Chan watches eagerly as you unwrap your gift, looking almost more excited than you.',
  'A tiny sparkle escapes the box as you lift the lid. Someone certainly went through a lot of trouble!',
  'The ribbon falls away, and your Christmas surprise is finally revealed.',
  "There's a small note inside: 'Thank you for spending another wonderful day with us!'",
  "Onee-Chan claps her hands. 'Another successful delivery! Santa would be proud!'",
  'The room seems a little warmer as you discover what is waiting inside.',
  'For a brief moment, the sound of sleigh bells echoes through the room. How mysterious.',
  'The gift might be small, but the thought behind it is certainly not.',
  "Onee-Chan leans closer to inspect the contents. 'Ooh, that's a nice one! Take good care of it!'",
]);
const SPECIAL_LINES = Object.freeze({
  eve: Object.freeze([
    "Christmas Eve has finally arrived! Onee-Chan has been busy preparing something special, and it looks like one of the presents has your name on it.",
    "It's a quiet Christmas Eve. Outside, the winter air is cold, but beneath the glowing tree sits a gift prepared especially for you.",
    "Onee-Chan peeks out from behind the Christmas tree. 'Psst! Santa said I could give you this one a little early. Don't tell anyone!'",
    "The stockings are hanging, the presents are wrapped, and everything is ready for tomorrow. But there's still one little surprise waiting tonight.",
    "As the evening grows late, Onee-Chan approaches with a softly wrapped gift. 'Merry Christmas Eve! I hope tomorrow brings you something wonderful.'",
  ]),
  christmas: Object.freeze([
    "Merry Christmas! Onee-Chan practically bursts through the door carrying an enormous present. 'Wake up, wake up! It's finally Christmas!'",
    "Morning sunlight shines through the curtains. Beneath the Christmas tree waits a golden present with a little card reading: 'For someone very special.'",
    "Onee-Chan is already waiting beside the tree when you arrive. 'I've been guarding this present all morning! Now hurry up and open it!'",
    'The house is filled with laughter, music, and the sound of wrapping paper being torn apart. In the middle of the celebration, Onee-Chan hands you your own special gift.',
    "It's Christmas morning, and there's a particularly beautiful present sitting beneath the tree. Onee-Chan smiles. 'This one's from all of us. Merry Christmas!'",
  ]),
  newyear: Object.freeze([
    'The final evening of the year has arrived. Fireworks illuminate the night sky as Onee-Chan brings out one last Christmas present.',
    "The countdown begins. Ten... nine... eight... As the final seconds tick away, Onee-Chan places a beautifully wrapped box in your hands.",
    "Another year is coming to an end. Before the celebrations begin, Onee-Chan smiles and says, 'We couldn't possibly let you leave without one last present!'",
    'The clock approaches midnight. Outside, the first fireworks begin to bloom. Beneath the Christmas tree, one final gift awaits its owner.',
    "With the year drawing to a close, Onee-Chan gathers everyone around the tree. 'Thank you for another wonderful year! Here's one last surprise before we say goodbye!'",
  ]),
});
const SECRET_LINES = Object.freeze([
  "There seems to be one more surprise inside that no one noticed… Let's take a peek, shall we?",
  'Hm? Something is still left at the bottom of the box…',
  'It looks like a card was left behind after the party. I wonder who it belongs to?',
  "Wait just a moment… there's still something tucked away in here.",
  'One final surprise seems to have been hidden beneath the wrapping.',
]);
const GIF_FILES = Object.freeze({
  common: 'advent_common.gif', uncommon: 'advent_uncommon.gif', lucky: 'advent_lucky.gif',
  eve: 'advent_eve.gif', christmas: 'advent_christmas.gif', newyear: 'advent_newyear.gif',
  secret: 'advent_secret.gif', exchange: 'exchange_ticket.gif', redeem: 'redeem_present.gif',
});
module.exports = { START_DAY, END_DAY, SECRET_CARD_NAME, NORMAL_WEIGHTS, NORMAL_REWARD_WEIGHTS, OSR_TO_UR_WEIGHTS, OPENERS, FLAVORS, SPECIAL_LINES, SECRET_LINES, GIF_FILES };
