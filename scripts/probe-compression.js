'use strict';

// Does network compression get around the slow transfers on this Atlas cluster?
// Read-only. Downloads the largest inventory twice without and twice with zlib,
// about 4 MB in total. Best run WHILE the cluster is slow.
// Run from the repository root: node scripts/probe-compression.js
const mongoose = require('mongoose');
const { performance } = require('node:perf_hooks');
const config = require('../config.json');

async function trial(label, compressors, id) {
  const connection = await mongoose.createConnection(config.mongoUri, {
    compressors, maxPoolSize: 1, serverSelectionTimeoutMS: 12_000,
  }).asPromise();
  try {
    const users = connection.db.collection('users');
    let target = id;
    if (!target) {
      const [largest] = await users.aggregate([
        { $project: { id: 1, bytes: { $bsonSize: '$$ROOT' } } }, { $sort: { bytes: -1 } }, { $limit: 1 },
      ]).toArray();
      target = largest.id;
      const hello = await connection.db.admin().command({ hello: 1, compression: ['zlib'] });
      console.log(`Largest player document: ${(largest.bytes / 1e6).toFixed(2)} MB`);
      console.log(`Atlas accepts zlib: ${hello.compression?.includes('zlib') ? 'yes' : 'NO'}`);
    }
    for (let i = 1; i <= 2; i++) {
      const start = performance.now();
      await users.findOne({ id: target }, { projection: { cards: 1 } });
      console.log(`${label} #${i}: ${Math.round(performance.now() - start)} ms`);
    }
    return target;
  } finally {
    await connection.close();
  }
}

(async () => {
  const id = await trial('no compression', [], null);
  await trial('zlib          ', ['zlib'], id);
  console.log('If zlib is several times faster while the cluster is slow, Atlas is limiting compressed bytes.');
})().catch(err => {
  console.error('Probe failed:', err?.name, String(err?.message || '').slice(0, 180));
  process.exitCode = 1;
});
