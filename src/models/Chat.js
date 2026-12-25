import mongoose from 'mongoose';
import { MODERATION } from '../utils/constants.js';

const chatSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    authorName: { type: String, required: true },
    avatar: { type: String, default: null },
    text: { type: String, required: true, maxlength: 280 },
    moderationStatus: {
      type: String,
      enum: Object.values(MODERATION),
      default: MODERATION.PENDING,
    },
    timestamp: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);

chatSchema.index({ matchId: 1, timestamp: -1 });
// Keep the stored history bounded without an external job.
chatSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 7 });

export const Chat = mongoose.model('Chat', chatSchema);
