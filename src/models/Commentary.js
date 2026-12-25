import mongoose from 'mongoose';

const commentarySchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    seq: { type: Number, required: true },
    text: { type: String, required: true },
    status: { type: String, enum: ['pending', 'ready', 'failed'], default: 'ready' },
    generatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

commentarySchema.index({ matchId: 1, seq: 1 }, { unique: true });
commentarySchema.index({ matchId: 1, generatedAt: -1 });

export const Commentary = mongoose.model('Commentary', commentarySchema);
