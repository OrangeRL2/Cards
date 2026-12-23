const { Schema, model } = require('mongoose');

const cardInfoSchema = new Schema({
  name: { type: String, required: true },
  rarity: { type: String, required: true },
  variant: { type: String, default: null },
  count: { type: Number, default: 0 },
  firstAcquiredAt: { type: Date },       // optional: first time user got the card
  lastAcquiredAt: { type: Date },        // replaces timestamps array
  locked: { type: Boolean, default: false },
});

const recentAcquisitionCardSchema = new Schema({
  name: { type: String, required: true },
  rarity: { type: String, required: true },
  variant: { type: String, default: null },
  count: { type: Number, default: 1, min: 1 },
}, { _id: false, timestamps: false });

const recentAcquisitionSchema = new Schema({
  acquiredAt: { type: Date, required: true },
  cards: { type: [recentAcquisitionCardSchema], default: [] },
}, { _id: false, timestamps: false });

const pendingAttemptSchema = new Schema({
  // allow mongoose to create a stable _id for each attempt subdocument
  id: { type: String, required: true, index: true }, // unique attempt id supplied by code (nanoid)
  name: { type: String, required: true },
  rarity: { type: String, required: true },
  stage: { type: Number, required: true },
  startedAt: { type: Date, required: true },
  readyAt: { type: Date, required: true },
  resolved: { type: Boolean, default: false },
  success: { type: Boolean, default: null },
  effectsApplied: { type: Boolean, default: false },
  effectsTrace: { type: Schema.Types.Mixed, default: {} },
}, { timestamps: false }); // keep subdocument timestamps off

// The Christmas voucher ledger lives on the User document so exchanging
// Padorus and issuing/redeeming tickets can be a single atomic write.
const xmas2TicketSchema = new Schema({
  id: { type: String, required: true },
  category: { type: String, required: true },
  issuedAt: { type: Date, required: true },
  surrenderedNumbers: { type: [Number], default: [] },
  redeemedAt: { type: Date, default: null },
  redeemedCard: { type: new Schema({ name: String, rarity: String }, { _id: false }), default: null },
}, { _id: false, timestamps: false });

const xmas2AdventCardSchema = new Schema({
  name: { type: String, required: true },
  rarity: { type: String, required: true },
  count: { type: Number, default: 1 },
  // Optional historical inventory count for special-pull result pages.
  ownedCount: { type: Number, default: undefined },
}, { _id: false, timestamps: false });
const xmas2AdventClaimSchema = new Schema({
  day: { type: Number, required: true },
  claimedAt: { type: Date, required: true },
  tier: { type: String, required: true },
  eventPulls: { type: Number, default: 0 },
  guessAttempts: { type: Number, default: 0 },
  rewardKind: { type: String, default: null },
  fans: { type: Number, default: 0 },
  cards: { type: [xmas2AdventCardSchema], default: [] },
  openerIndex: { type: Number, default: 0 },
  flavorIndex: { type: Number, default: 0 },
  secretLineIndex: { type: Number, default: 0 },
  secretRevealedAt: { type: Date, default: null },
}, { _id: false, timestamps: false });

// Persistent Christmas pack receipts make the extra gifts one-time, even
// when a player opens multiple hub sessions or switches bot hosts.
const xmas2SpecialPullSchema = new Schema({
  kind: { type: String, enum: ['eve', 'christmas'], required: true },
  claimedAt: { type: Date, required: true },
  cards: { type: [xmas2AdventCardSchema], default: [] },
}, { _id: false, timestamps: false });

const xmas2LedgerSchema = new Schema({
  claims: { type: Map, of: Number, default: () => ({}) },
  tickets: { type: [xmas2TicketSchema], default: [] },
  adventClaims: { type: [xmas2AdventClaimSchema], default: [] },
  specialPulls: { type: [xmas2SpecialPullSchema], default: [] },
}, { _id: false, timestamps: false });

const userSchema = new Schema({
  id: { type: String, required: true, unique: true },
  pulls: { type: Number, default: 0 },
  pullsSinceLastSEC: { type: Number, default: 0 },
  points: { type: Number, default: 0 },
  // Stored bonus Holodori personal Guess summons from Christmas Advent presents.
  holodoriBonusGuesses: { type: Number, default: 0, min: 0 },
  cards: { type: [cardInfoSchema], default: [] },
  xmas2: { type: xmas2LedgerSchema, default: () => ({}) },
  recentAcquisitions: { type: [recentAcquisitionSchema], default: [] },
  liveCooldowns: {
    stage_1: { type: Date, default: null },
    stage_2: { type: Date, default: null },
    stage_3: { type: Date, default: null },
    stage_4: { type: Date, default: null },
    stage_5: { type: Date, default: null },
  },
  lastLiveOptions: {
  stage_1: { type: new Schema({ multi: Boolean, any: Boolean }, { _id: false }), default: null },
  stage_2: { type: new Schema({ multi: Boolean, any: Boolean }, { _id: false }), default: null },
  stage_3: { type: new Schema({ multi: Boolean, any: Boolean }, { _id: false }), default: null },
  stage_4: { type: new Schema({ multi: Boolean, any: Boolean }, { _id: false }), default: null },
  stage_5: { type: new Schema({ multi: Boolean, any: Boolean }, { _id: false }), default: null },
},
  pendingAttempts: { type: [pendingAttemptSchema], default: [] },
}, { timestamps: true });

// userSchema.id already declares unique: true; a separate index({ id: 1 })
// would duplicate it and trigger a Mongoose warning.

module.exports = model('User', userSchema);
