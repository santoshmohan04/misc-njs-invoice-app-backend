const { RefreshToken } = require('../../models/refreshToken');
const BaseRepository = require('./baseRepository');
const { createHash } = require('crypto');

const hashToken = (token) => createHash('sha256').update(token).digest('hex');

class RefreshTokenRepository extends BaseRepository {
  constructor() {
    super(RefreshToken);
  }

  async createToken(payload) {
    const tokenHash = hashToken(payload.token);
    const { token, ...safePayload } = payload;
    return this.create({ ...safePayload, tokenHash });
  }

  async findActiveToken(token) {
    return this.model.findOne({
      $or: [{ tokenHash: hashToken(token) }, { token }],
      revoked: false,
      expiresAt: { $gt: new Date() },
    }).select('+tokenHash +token');
  }

  async findTokenForReuseDetection(token) {
    return this.model.findOne({ $or: [{ tokenHash: hashToken(token) }, { token }] }).select('+tokenHash +token +parentTokenHash +replacedByHash');
  }

  async revokeToken(token, metadata = {}) {
    return this.model.findOneAndUpdate(
      { $or: [{ tokenHash: hashToken(token) }, { token }], revoked: false },
      {
        $set: {
          revoked: true,
          revokedAt: new Date(),
          revokeReason: metadata.reason || 'manual',
        },
      },
      { new: true }
    );
  }

  async consumeForRotation(tokenDocId, replacedByHash, familyId) {
    return this.model.findOneAndUpdate(
      { _id: tokenDocId, revoked: false, expiresAt: { $gt: new Date() } },
      { $set: { revoked: true, revokedAt: new Date(), revokeReason: 'rotated', lastUsedAt: new Date(), replacedByHash, familyId } },
      { new: true }
    );
  }

  async revokeFamily(familyId, reason = 'refresh-token-reuse') {
    if (!familyId) return { modifiedCount: 0 };
    return this.model.updateMany(
      { familyId, revoked: false },
      { $set: { revoked: true, revokedAt: new Date(), revokeReason: reason } }
    );
  }

  async revokeFamilyForReuse(familyId) {
    if (!familyId) return null;
    return this.model.findOneAndUpdate(
      { familyId, reusedAt: null },
      { $set: { reusedAt: new Date() } },
      { new: true }
    );
  }

  static hashToken(token) { return hashToken(token); }

  async revokeByUser(userId, metadata = {}) {
    return this.model.updateMany(
      { userId, revoked: false },
      {
        $set: {
          revoked: true,
          revokedAt: new Date(),
          revokeReason: metadata.reason || 'logout-all',
        },
      }
    );
  }

  async removeExpiredRevoked() {
    return this.model.deleteMany({
      $or: [
        { expiresAt: { $lte: new Date() } },
        { revoked: true, updatedAt: { $lte: new Date(Date.now() - (1000 * 60 * 60 * 24 * 7)) } },
      ],
    });
  }
}

module.exports = new RefreshTokenRepository();
