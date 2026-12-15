'use strict';
const { Schema, model, models } = require('mongoose');

// One document per JST date, shared by every eligible role holder.
const schema = new Schema({
  _id: { type: String, required: true },
  used: { type: Number, required: true, default: 0 },
}, { versionKey: false });

module.exports = models.HolodoriGuessAnswerDay || model('HolodoriGuessAnswerDay', schema);
