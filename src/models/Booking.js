import mongoose from 'mongoose';

// pending -> paid -> approved -> completed, or -> cancelled
export const STATUSES = ['pending', 'paid', 'approved', 'completed', 'cancelled'];

const bookingSchema = new mongoose.Schema(
  {
    turf: { type: mongoose.Schema.Types.ObjectId, ref: 'Turf', required: true },
    player: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: String, required: true }, // 'YYYY-MM-DD'
    slot: { type: Number, required: true, min: 0, max: 23 }, // start hour, 18 = 6pm-7pm
    price: { type: Number, required: true }, // copied from the turf at booking time
    status: { type: String, enum: STATUSES, default: 'pending' },
    // false once cancelled, so the slot becomes free again (see index below).
    isActive: { type: Boolean, default: true },
    // An unpaid booking holds the slot only until this time.
    expiresAt: { type: Date, required: true },
    stripeSessionId: String,
    paymentIntentId: String,
    paidAt: Date,
    refunded: { type: Boolean, default: false },
  },
  { timestamps: true }
);

// THE double-booking rule: MongoDB itself refuses a second active booking for
// the same turf, date and slot. This holds even if two players click "Book"
// at the same millisecond, which an "if exists" check in code cannot promise.
bookingSchema.index(
  { turf: 1, date: 1, slot: 1 },
  { unique: true, partialFilterExpression: { isActive: true } }
);

export default mongoose.model('Booking', bookingSchema);
