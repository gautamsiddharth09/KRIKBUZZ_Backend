import mongoose from 'mongoose';

const ballSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, index: true },
    // Monotonically increasing delivery sequence, unique inside a match.
    seq: { type: Number, required: true },
    innings: { type: Number, required: true, min: 1, max: 2 },
    over: { type: Number, required: true },
    ball: { type: Number, required: true, min: 0, max: 6 },
    // Runs credited to the batter (extras are stored separately).
    runs: { type: Number, required: true, default: 0 },
    extras: { type: Number, default: 0 },
    extraType: {
      type: String,
      enum: ['none', 'wide', 'no-ball', 'bye', 'leg-bye'],
      default: 'none',
    },
    totalRuns: { type: Number, required: true, default: 0 },
    isLegal: { type: Boolean, default: true },
    isWicket: { type: Boolean, default: false },
    wicketType: { type: String, default: null },
    batsman: { type: String, default: '' },
    bowler: { type: String, default: '' },
    timestamp: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

// CRITICAL: prevents duplicate sequence numbers when multiple simulator workers race.
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, innings: 1, over: 1 });
ballSchema.index({ matchId: 1, timestamp: -1 });

export const Ball = mongoose.model('Ball', ballSchema);
