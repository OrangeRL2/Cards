'use strict';

// Use the configured Christmas loading GIF while XMAS2 Padoru pulls are active.
// No URL configured (or the event is inactive) -> preserve the normal GIF rotation.
// This changes the loading animation only; pack results and SEC reveals are untouched.
const config = require('../config.json');
const { isXmas2PullActive } = require('./xmas2PullBonus');

let warnedBadGifUrl = false;

function choosePullLoadingGif(normalGifs, now = new Date(), settings = config, rng = Math.random) {
  const configured = typeof settings.xmas2PullGifUrl === 'string'
    ? settings.xmas2PullGifUrl.trim()
    : '';

  if (configured && isXmas2PullActive(now, settings)) {
    try {
      const parsed = new URL(configured);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname) {
        return configured;
      }
    } catch { /* invalid URL, fall back below */ }

    if (!warnedBadGifUrl) {
      console.warn('[xmas2] xmas2PullGifUrl must be a complete http(s) URL; using normal pull GIFs.');
      warnedBadGifUrl = true;
    }
  }

  // Do not alter the ordinary animations or their weighting.
  return normalGifs[Math.floor(rng() * normalGifs.length)];
}

module.exports = { choosePullLoadingGif };
