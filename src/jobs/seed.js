import mongoose from 'mongoose';
import { Match } from '../models/Match.js';
import { connectDB, disconnectDB } from '../config/db.js';
import { ensureDemoMatch } from '../services/matchService.js';
import { logger } from '../config/logger.js';

const EXTRA_MATCHES = [
  {
    matchId: 'ind-aus-2nd-t20',
    teams: {
      a: { name: 'India Blues', short: 'IND', color: '#22C55E' },
      b: { name: 'Australia Gold', short: 'AUS', color: '#F59E0B' },
    },
    status: 'upcoming',
  },
  {
    matchId: 'eng-nz-1st-odi',
    teams: {
      a: { name: 'England', short: 'ENG', color: '#A78BFA' },
      b: { name: 'New Zealand', short: 'NZ', color: '#B7F34A' },
    },
    status: 'upcoming',
  },
  {
    matchId: 'sa-pak-3rd-t20',
    teams: {
      a: { name: 'South Africa', short: 'SA', color: '#22C55E' },
      b: { name: 'Pakistan', short: 'PAK', color: '#EF4444' },
    },
    status: 'completed',
    score: 168,
    wickets: 7,
    legalBalls: 120,
    runRate: 8.4,
    target: 169,
  },
];

/** Idempotent seed: safe to run on every boot. */
export async function seedMatches() {
  await ensureDemoMatch();
  await Promise.all(
    EXTRA_MATCHES.map((match) =>
      Match.updateOne({ matchId: match.matchId }, { $setOnInsert: match }, { upsert: true }),
    ),
  );
  logger.info('Match seed complete');
}

// Allow `npm run seed` as a standalone command.
if (process.argv[1]?.endsWith('seed.js')) {
  try {
    await connectDB();
    await seedMatches();
  } catch (error) {
    logger.error('Seed failed', { message: error.message });
  } finally {
    await disconnectDB();
    await mongoose.disconnect().catch(() => {});
    process.exit(0);
  }
}
