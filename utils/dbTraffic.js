'use strict';

// Optional traffic meter: which command or job downloads the most from MongoDB?
// Turn it on with "dbTrafficMeter": true in config.json. It prints a ranking
// every hour and does not write anything to the database.
//
// Sizes are BSON sizes before network compression, so use them to rank sources
// against each other. Atlas shows the bytes that actually cross the network.
const { AsyncLocalStorage } = require('node:async_hooks');

let config = {};
try { config = require('../config.json'); } catch { /* scripts and tests */ }

// Button IDs contain users, sessions and timestamps; keep only the fixed prefix.
const buttonName = id => id.split(/[\n:]/)[0].replace(/[_-]?\d{6,}.*$/, '').slice(0, 40) || 'unknown';

const enabled = config.dbTrafficMeter === true;
const REPORT_MS = Math.max(1, Number(config.dbTrafficReportMinutes) || 60) * 60_000;
const source = new AsyncLocalStorage();
const totals = new Map();
const pending = new Map();
let startedAt = Date.now();
let timer = null;

function sourceLabel(event, payload) {
  if (event === 'messageCreate') {
    const text = String(payload?.content || '');
    return text.startsWith('!') ? text.split(/\s/)[0].slice(0, 40) : 'chat message';
  }
  if (payload?.commandName) return `/${payload.commandName}`;
  const id = String(payload?.customId || '');
  if (id.startsWith('stream\n')) return `button stream:${id.split('\n')[2] || '?'}`;
  return `button ${buttonName(id)}`;
}

// Every database call made while handling a Discord event inherits its label,
// including calls from button collectors. Anything unlabelled is a background job.
function labelClient(client) {
  if (!enabled) return;
  const emit = client.emit;
  client.emit = function labelledEmit(event, ...args) {
    if (event !== 'interactionCreate' && event !== 'messageCreate') return emit.call(this, event, ...args);
    return source.run(sourceLabel(event, args[0]), () => emit.call(this, event, ...args));
  };
}

function report(limit = 15) {
  const hours = Math.max((Date.now() - startedAt) / 3_600_000, 1 / 60);
  const rows = [...totals.entries()]
    .map(([name, t]) => ({ name, ...t }))
    .sort((a, b) => b.bytes - a.bytes);
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  const lines = rows.slice(0, limit).map(row =>
    `  ${(row.bytes / 1e6).toFixed(2).padStart(9)} MB  ${String(row.calls).padStart(6)} calls  ` +
    `${(row.bytes / row.calls / 1e3).toFixed(1).padStart(8)} KB avg  ${(row.ms / row.calls).toFixed(0).padStart(5)} ms avg  ${row.name}`);
  return `[db-traffic] last ${hours.toFixed(1)}h: ${(total / 1e6).toFixed(2)} MB from MongoDB ` +
    `(${(total / 1e3 / (hours * 3600)).toFixed(2)} KB/s before compression)\n${lines.join('\n')}`;
}

function reset() { totals.clear(); startedAt = Date.now(); }

function start(mongoose) {
  if (!enabled || timer) return;
  const { calculateObjectSize } = mongoose.mongo.BSON;
  const client = mongoose.connection.getClient();
  const keyOf = event => `${event.connectionId}:${event.requestId}`;

  client.on('commandStarted', event => {
    const target = event.commandName === 'getMore' ? event.command.collection : event.command[event.commandName];
    pending.set(keyOf(event),
      `${source.getStore() || 'background'} | ${typeof target === 'string' ? target : 'db'}.${event.commandName}`);
  });
  client.on('commandFailed', event => pending.delete(keyOf(event)));
  client.on('commandSucceeded', event => {
    const key = keyOf(event);
    const name = pending.get(key);
    pending.delete(key);
    if (!name) return;
    let bytes = 0;
    try { bytes = calculateObjectSize(event.reply); } catch { return; }
    const row = totals.get(name) || { bytes: 0, calls: 0, ms: 0 };
    row.bytes += bytes; row.calls += 1; row.ms += event.duration;
    totals.set(name, row);
  });

  timer = setInterval(() => { console.log(report()); reset(); }, REPORT_MS);
  timer.unref?.();
  console.log(`[db-traffic] meter on; reporting every ${REPORT_MS / 60_000} minutes.`);
}

module.exports = { enabled, labelClient, start, report, reset };
