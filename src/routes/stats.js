import { Router } from 'express';
import User from '../models/User.js';
import Turf from '../models/Turf.js';
import Booking from '../models/Booking.js';
import { verifyToken } from '../middleware/auth.js';

const router = Router();

// Money we actually kept: paid and not refunded.
const EARNED = { paidAt: { $exists: true }, refunded: false };

// { pending: 2, paid: 5, ... } from a list of bookings matching `match`.
async function countByStatus(match) {
  const rows = await Booking.aggregate([{ $match: match }, { $group: { _id: '$status', count: { $sum: 1 } } }]);
  return Object.fromEntries(rows.map((r) => [r._id, r.count]));
}

async function sumPrice(match) {
  const [row] = await Booking.aggregate([{ $match: match }, { $group: { _id: null, total: { $sum: '$price' } } }]);
  return row?.total ?? 0;
}

// Earnings per month for the last 6 months, for the dashboard chart.
// Months with no income are filled with 0 so the chart has no gaps.
async function monthlyRevenue(match) {
  const since = new Date();
  since.setMonth(since.getMonth() - 5, 1);
  since.setHours(0, 0, 0, 0);
  const rows = await Booking.aggregate([
    { $match: { ...match, paidAt: { $gte: since } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m', date: '$paidAt', timezone: 'Asia/Dhaka' } },
        revenue: { $sum: '$price' },
      },
    },
  ]);
  const byMonth = Object.fromEntries(rows.map((r) => [r._id, r.revenue]));
  return Array.from({ length: 6 }, (_, i) => {
    const d = new Date(since);
    d.setMonth(since.getMonth() + i);
    const month = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' }).slice(0, 7);
    return { month, revenue: byMonth[month] ?? 0 };
  });
}

// GET /api/stats: each role gets the numbers for its own dashboard.
router.get('/', verifyToken, async (req, res) => {
  const { role, _id } = req.user;

  if (role === 'admin') {
    const [users, turfs, bookings, revenue, chart, usersByRole] = await Promise.all([
      User.countDocuments(),
      Turf.countDocuments(),
      countByStatus({}),
      sumPrice(EARNED),
      monthlyRevenue(EARNED),
      User.aggregate([{ $group: { _id: '$role', count: { $sum: 1 } } }]),
    ]);
    return res.json({
      users,
      usersByRole: Object.fromEntries(usersByRole.map((r) => [r._id, r.count])),
      turfs,
      bookings,
      revenue,
      chart,
    });
  }

  if (role === 'owner') {
    const turfIds = await Turf.find({ owner: _id }).distinct('_id');
    const mine = { turf: { $in: turfIds } };
    const [bookings, revenue, chart] = await Promise.all([
      countByStatus(mine),
      sumPrice({ ...mine, ...EARNED }),
      monthlyRevenue({ ...mine, ...EARNED }),
    ]);
    // bookings.paid = waiting for the owner to approve
    return res.json({ turfs: turfIds.length, bookings, revenue, chart });
  }

  // player
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
  const mine = { player: _id };
  const [bookings, spent, upcoming] = await Promise.all([
    countByStatus(mine),
    sumPrice({ ...mine, ...EARNED }),
    Booking.countDocuments({ ...mine, status: { $in: ['paid', 'approved'] }, date: { $gte: today } }),
  ]);
  res.json({ bookings, spent, upcoming });
});

export default router;
