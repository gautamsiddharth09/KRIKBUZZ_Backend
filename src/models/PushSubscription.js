import mongoose from 'mongoose';

/**
 * One browser push endpoint. `endpoint` is unique so repeated subscribe calls
 * (e.g. on every app boot) simply refresh the keys instead of creating duplicates.
 */
const pushSubscriptionSchema = new mongoose.Schema(
  {
    endpoint: { type: String, required: true, unique: true, index: true },
    keys: {
      p256dh: { type: String, required: true },
      auth: { type: String, required: true },
    },
    matchId: { type: String, default: 'demo', index: true },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

export const PushSubscription = mongoose.model('PushSubscription', pushSubscriptionSchema);
