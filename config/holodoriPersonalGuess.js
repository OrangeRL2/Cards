'use strict';

// Holodori personal Guess configuration. The mode modifiers are public,
// but the user's individual HOLODORI rarity weights/restrictions are PRIVATE.
// Never display the underlying account-specific weights in a Discord menu.
module.exports = Object.freeze({
  unlimitedUserIds: Object.freeze([
    '153551890976735232',
  ]),
  // 4★, unsigned 5★ and signed 5★ weights are multiplied by these factors;
  // 3★ takes the inverse adjustment. Zero-weight tiers remain zero.
  // Random uses the original weights, even if it chooses a Jacket challenge.
  modeHigherTierMultipliers: Object.freeze({
    random: 1,
    jacket: 0.75,
    song: 0.75,
    holomem: 0.75,
    bw: 1.35,
    '30px': 1.2,
    bw30px: 1.75,
  }),
  // BW and 30px are harder JACKET variants; their answers are song names.
  // 30px: a random 30-by-30 crop displayed at 250-by-250 with nearest-neighbor
  // upscaling to keep the pixels visible in Discord.
  imageModes: Object.freeze({
    bw: Object.freeze({ cropSize: 250, grayscale: true }),
    '30px': Object.freeze({ cropSize: 30, displaySize: 250 }),
    bw30px: Object.freeze({ cropSize: 30, displaySize: 250, grayscale: true }),
  }),
});
