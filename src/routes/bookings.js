import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Booking, { STATUSES } from '../models/Booking.js';
import Turf from '../models/Turf.js';
import { verifyToken, verifyPlayer, verifyOwner, verifyAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { stripe } from '../utils/stripe.js';

const router = Router();
export const HOLD_MINUTES = 15;

// Dates and hours are checked in Bangladesh time, whatever timezone the server runs in.
function nowInDhaka() {
  const now = new Date();
  return {
    today: now.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }), // 'YYYY-MM-DD'
    hour: Number(now.toLocaleString('en-US', { timeZone: 'Asia/Dhaka', hour: 'numeric', hourCycle: 'h23' })),
  };
}

// Unpaid bookings whose hold time is over no longer block the slot.
export const releaseExpired = (filter = {}) =>
  Booking.updateMany(
    { ...filter, status: 'pending', expiresAt: { $lt: new Date() } },
    { status: 'cancelled', isActive: false }
  );

const pagination = (q) => {
  const page = Math.max(1, Number(q.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(q.limit) || 10));
  return { page, limit, skip: (page - 1) * limit };
};

// PUBLIC: which slots of a turf are taken on a date, so the UI can grey them out.
// GET /api/bookings/booked-slots?turf=<id>&date=2026-12-25
router.get('/booked-slots', async (req, res) => {
  const { turf, date } = req.query;
  if (!mongoose.isValidObjectId(turf) || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) {
    return res.status(400).json({ message: 'turf and date (YYYY-MM-DD) are required' });
  }
  await releaseExpired({ turf, date });
  const slots = await Booking.find({ turf, date, isActive: true }).distinct('slot');
  res.json({ slots });
});

const createSchema = z.object({
  turfId: z.string().refine(mongoose.isValidObjectId, 'Invalid turf id'),
  date: z.iso.date('Date must be YYYY-MM-DD'),
  slot: z.number().int().min(0).max(23),
});

// Player books a slot. Creates a 'pending' booking that holds the slot for
// HOLD_MINUTES while they pay. The price is taken from the DB, never the client.
router.post('/', verifyToken, verifyPlayer, validate(createSchema), async (req, res) => {
  const { turfId, date, slot } = req.body;
  const turf = await Turf.findById(turfId);
  if (!turf) return res.status(404).json({ message: 'Turf not found' });

  if (slot < turf.openHour || slot >= turf.closeHour) {
    return res.status(400).json({ message: `This turf is open from ${turf.openHour}:00 to ${turf.closeHour}:00` });
  }
  const { today, hour } = nowInDhaka();
  if (date < today || (date === today && slot <= hour)) {
    return res.status(400).json({ message: 'You cannot book a time in the past' });
  }

  await releaseExpired({ turf: turf._id, date, slot });
  try {
    const booking = await Booking.create({
      turf: turf._id,
      player: req.user._id,
      date,
      slot,
      price: turf.pricePerHour,
      expiresAt: new Date(Date.now() + HOLD_MINUTES * 60 * 1000),
    });
    res.status(201).json({ booking });
  } catch (err) {
    // 11000 = duplicate key: the unique index found an active booking for this slot.
    if (err.code === 11000) return res.status(409).json({ message: 'This slot is already booked' });
    throw err;
  }
});

// Player: own booking history with payment status.
router.get('/my', verifyToken, verifyPlayer, async (req, res) => {
  await releaseExpired({ player: req.user._id });
  const bookings = await Booking.find({ player: req.user._id })
    .sort({ createdAt: -1 })
    .populate('turf', 'name location image');
  res.json({ bookings });
});

// Owner: bookings on their own turfs. ?status=paid to see what needs approval.
router.get('/owner', verifyToken, verifyOwner, async (req, res) => {
  const turfIds = await Turf.find({ owner: req.user._id }).distinct('_id');
  const filter = { turf: { $in: turfIds } };
  if (STATUSES.includes(req.query.status)) filter.status = req.query.status;
  const bookings = await Booking.find(filter)
    .sort({ date: -1, slot: -1 })
    .populate('turf', 'name')
    .populate('player', 'name email');
  res.json({ bookings });
});

// Admin: every booking. ?paid=true lists only payments (for the payments page).
router.get('/', verifyToken, verifyAdmin, async (req, res) => {
  const { page, limit, skip } = pagination(req.query);
  const filter = {};
  if (STATUSES.includes(req.query.status)) filter.status = req.query.status;
  if (req.query.paid === 'true') filter.paidAt = { $exists: true };

  const [bookings, total] = await Promise.all([
    Booking.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate('turf', 'name')
      .populate('player', 'name email'),
    Booking.countDocuments(filter),
  ]);
  res.json({ bookings, total, page, totalPages: Math.ceil(total / limit) });
});

// Who may move a booking from one status to another. Anything not listed is refused.
const TRANSITIONS = {
  player: { pending: ['cancelled'] },
  owner: { paid: ['approved', 'cancelled'], approved: ['completed'] },
};

router.patch(
  '/:id/status',
  verifyToken,
  validate(z.object({ status: z.enum(STATUSES) })),
  async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid id' });
    const booking = await Booking.findById(req.params.id).populate('turf', 'owner');
    if (!booking) return res.status(404).json({ message: 'Booking not found' });

    // Ownership: players touch only their bookings, owners only bookings on their turfs.
    const { role, _id } = req.user;
    const isMine =
      (role === 'player' && booking.player.equals(_id)) || (role === 'owner' && booking.turf.owner.equals(_id));
    if (!isMine) return res.status(403).json({ message: 'Not your booking' });

    const next = req.body.status;
    if (!TRANSITIONS[role]?.[booking.status]?.includes(next)) {
      return res.status(400).json({ message: `Cannot change from ${booking.status} to ${next}` });
    }

    // Owner declines a paid booking: give the money back through Stripe.
    if (next === 'cancelled' && booking.paymentIntentId && !booking.refunded) {
      await stripe.refunds.create({ payment_intent: booking.paymentIntentId });
      booking.refunded = true;
    }
    booking.status = next;
    if (next === 'cancelled') booking.isActive = false;
    await booking.save();
    res.json({ booking });
  }
);

// Player removes an unpaid or cancelled booking from their history.
// Paid bookings are never deleted: they are payment records.
router.delete('/:id', verifyToken, verifyPlayer, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid id' });
  const booking = await Booking.findById(req.params.id);
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  if (!booking.player.equals(req.user._id)) return res.status(403).json({ message: 'Not your booking' });
  if (booking.paidAt || !['pending', 'cancelled'].includes(booking.status)) {
    return res.status(400).json({ message: 'Paid bookings cannot be deleted' });
  }
  await booking.deleteOne();
  res.json({ message: 'Booking deleted' });
});

export default router;
