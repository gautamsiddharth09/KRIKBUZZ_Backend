import mongoose from 'mongoose';

const teamSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    short: { type: String, required: true, maxlength: 4 },
    color: { type: String, default: '#B7F34A' },
  },
  { _id: false },
);

const matchSchema = new mongoose.Schema(
  {
    matchId: { type: String, required: true, unique: true, index: true },
    teams: { a: { type: teamSchema, required: true }, b: { type: teamSchema, required: true } },
    status: {
      type: String,
      enum: ['upcoming', 'live', 'completed'],
      default: 'upcoming',
      index: true,
    },
    innings: { type: Number, min: 1, max: 2, default: 1 },
    // Batting team is the team currently facing deliveries.
    battingTeam: { type: String, enum: ['a', 'b'], default: 'a' },
    bowlingTeam: { type: String, enum: ['a', 'b'], default: 'b' },
    score: { type: Number, default: 0 },
    wickets: { type: Number, default: 0 },
    legalBalls: { type: Number, default: 0 },
    runRate: { type: Number, default: 0 },
    target: { type: Number, default: null },
    firstInningsScore: { type: Number, default: null },
    currentBatsmen: {
      type: [
        new mongoose.Schema(
          {
            name: String,
            runs: { type: Number, default: 0 },
            balls: { type: Number, default: 0 },
            striker: { type: Boolean, default: false },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    currentBowler: {
      name: { type: String, default: '' },
      balls: { type: Number, default: 0 },
      runs: { type: Number, default: 0 },
      wickets: { type: Number, default: 0 },
    },
    partnership: {
      runs: { type: Number, default: 0 },
      balls: { type: Number, default: 0 },
    },
    // Full scorecards are stored so AI statistics can be calculated from data only.
    batters: {
      type: [
        new mongoose.Schema(
          {
            name: String,
            runs: { type: Number, default: 0 },
            balls: { type: Number, default: 0 },
            out: { type: Boolean, default: false },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    bowlers: {
      type: [
        new mongoose.Schema(
          {
            name: String,
            balls: { type: Number, default: 0 },
            runs: { type: Number, default: 0 },
            wickets: { type: Number, default: 0 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    lastOverRuns: { type: Number, default: 0 },
    // Last ball sequence persisted for this match; used for replay/deduplication.
    seq: { type: Number, default: 0 },
    extras: {
      wides: { type: Number, default: 0 },
      noBalls: { type: Number, default: 0 },
      byes: { type: Number, default: 0 },
      legByes: { type: Number, default: 0 },
      total: { type: Number, default: 0 },
    },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

matchSchema.index({ status: 1, updatedAt: -1 });

export const Match = mongoose.model('Match', matchSchema);
