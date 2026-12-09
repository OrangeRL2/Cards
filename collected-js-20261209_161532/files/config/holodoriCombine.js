'use strict';

// One new card per ten ★★★ cards. Adjust these before deployment if desired.
// Each set of percentages must add up to 100.
module.exports = Object.freeze({
  cost: 10,
  regular: Object.freeze({ four_star: 90, five_star: 8, signed: 2 }),
  // Accounts with reduced Holodori odds are never eligible for signed cards.
  reduced: Object.freeze({ four_star: 99.5, five_star: 0.5, signed: 0 }),
  // Accounts explicitly barred from 5★ remain barred from it here.
  no_five_star: Object.freeze({ four_star: 100, five_star: 0, signed: 0 }),
});
