'use strict';
const guessManager = require('../jobs/guessManager');

module.exports = {
  name: 'guessanswer',
  description: 'Reveal your personal Guess answer using the shared Yandere daily allowance.',
  async execute(message) {
    await guessManager.revealYandereGuessAnswer(message);
  },
};
