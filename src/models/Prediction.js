import mongoose from 'mongoose';
import { PREDICTION_BUCKETS } from '../utils/constants.js';

const predictionSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    innings: { type: Number, required: true },
    over: { type: Number, required: true },
    bucket: { type: String, required: true, enum: PREDICTION_BUCKETS },
    points: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['pending', 'scored', 'void'],
      default: 'pending',
    },
    actualRuns: { type: Number, default: null },
  },
  { timestamps: true },
);

// One prediction per user, per innings, per over — enforced by MongoDB itself.
predictionSchema.index({ matchId: 1, userId: 1, innings: 1, over: 1 }, { unique: true });
predictionSchema.index({ matchId: 1, over: 1, innings: 1 });

export const Prediction = mongoose.model('Prediction', predictionSchema);
