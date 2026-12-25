import mongoose from 'mongoose';

/**
 * Atomic delivery ledger keyed by `${matchId}:${seq}`.
 * The unique _id is the cross-instance dedupe guard: a reconnect, replay or
 * second backend node can never send the same wicket push twice.
 */
const pushDeliverySchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    matchId: { type: String, required: true },
    seq: { type: Number, required: true },
    sentAt: { type: Date, default: Date.now },
    subscriptions: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const PushDelivery = mongoose.model('PushDelivery', pushDeliverySchema);
