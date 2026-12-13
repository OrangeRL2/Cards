'use strict';
const { Schema, model } = require('mongoose');

const schema = new Schema({
  userId: { type: String, required: true },
  dayJST: { type: String, required: true },
  summons: { type: Number, default: 0, min: 0, max: 2 },
}, { timestamps: true });
schema.index({ userId: 1, dayJST: 1 }, { unique: true });
module.exports = model('HolodoriPersonalGuessDay', schema);
