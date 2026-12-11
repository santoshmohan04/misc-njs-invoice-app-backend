const mongoose = require('mongoose');
const { Schema } = mongoose;

const AuthActionTokenSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true },
  purpose: { type: String, required: true, enum: ['password_reset', 'email_verification'] },
  tokenHash: { type: String, required: true, unique: true, select: false },
  tokenVersion: { type: Number },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null },
}, { timestamps: true });

AuthActionTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
AuthActionTokenSchema.index({ userId: 1, purpose: 1, createdAt: -1 });

module.exports = { AuthActionToken: mongoose.model('AuthActionToken', AuthActionTokenSchema, 'auth_action_tokens') };
