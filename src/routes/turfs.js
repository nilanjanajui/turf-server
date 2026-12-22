import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Turf, { SPORTS } from '../models/Turf.js';
import Booking from '../models/Booking.js';
import { verifyToken, verifyOwner, verifyRole } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { escapeRegex } from '../utils/escapeRegex.js';

const router = Router();

const SORTS = {
  newest: { createdAt: -1 },
  price_asc: { pricePerHour: 1 },
  price_desc: { pricePerHour: -1 },
};

// PUBLIC listing. Search, filter, sort and pagination all happen in MongoDB,
// so the client only ever downloads one page.
// GET /api/turfs?search=&sport=&minPrice=&maxPrice=&sort=newest&page=1&limit=9
router.get('/', async (req, res) => {
  const { search, sport, minPrice, maxPrice } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 9));
  const sort = SORTS[req.query.sort] || SORTS.newest;

  const filter = {};
  if (search) {
    const safe = escapeRegex(search);
    filter.$or = [{ name: { $regex: safe, $options: 'i' } }, { location: { $regex: safe, $options: 'i' } }];
  }
  if (SPORTS.includes(sport)) filter.sportType = sport;
  // Ignores empty or invalid numbers instead of returning nothing.
  const price = {};
  if (Number(minPrice) > 0) price.$gte = Number(minPrice);
  if (Number(maxPrice) > 0) price.$lte = Number(maxPrice);
  if (Object.keys(price).length) filter.pricePerHour = price;

  const [turfs, total] = await Promise.all([
    Turf.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).populate('owner', 'name'),
    Turf.countDocuments(filter),
  ]);
  res.json({ turfs, total, page, totalPages: Math.ceil(total / limit) });
});

// The logged-in owner's own turfs (for the owner dashboard).
// Must come before '/:id', or Express would treat "mine" as an id.
router.get('/mine', verifyToken, verifyOwner, async (req, res) => {
  const turfs = await Turf.find({ owner: req.user._id }).sort({ createdAt: -1 });
  res.json({ turfs });
});

router.get('/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid id' });
  const turf = await Turf.findById(req.params.id).populate('owner', 'name email');
  if (!turf) return res.status(404).json({ message: 'Turf not found' });
  res.json({ turf });
});

const turfSchema = z
  .object({
    name: z.string().trim().min(3, 'Name must be at least 3 characters'),
    location: z.string().trim().min(2, 'Location is required'),
    sportType: z.enum(SPORTS),
    pricePerHour: z.number().positive('Price must be more than 0'),
    openHour: z.number().int().min(0).max(23),
    closeHour: z.number().int().min(1).max(24),
    image: z.url('Image must be a valid URL'),
    description: z.string().trim().max(1000).optional(),
  })
  // Client sends only allowed fields; "owner" is never taken from the body.
  .strict();

const hoursOk = (t) => t.openHour === undefined || t.closeHour === undefined || t.openHour < t.closeHour;
const hoursMsg = { message: 'Closing hour must be after opening hour', path: ['closeHour'] };

router.post('/', verifyToken, verifyOwner, validate(turfSchema.refine(hoursOk, hoursMsg)), async (req, res) => {
  const turf = await Turf.create({ ...req.body, owner: req.user._id });
  res.status(201).json({ turf });
});

// Loads the turf and checks ownership: owners may change only their own turfs,
// admins may change any. This check is on the server, so a hand-made request
// with someone else's turf id still gets 403.
async function loadOwnTurf(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid id' });
  const turf = await Turf.findById(req.params.id);
  if (!turf) return res.status(404).json({ message: 'Turf not found' });
  if (req.user.role !== 'admin' && !turf.owner.equals(req.user._id)) {
    return res.status(403).json({ message: 'You can only change your own turf' });
  }
  req.turf = turf;
  next();
}

const ownerOrAdmin = verifyRole('owner', 'admin');

router.patch('/:id', verifyToken, ownerOrAdmin, validate(turfSchema.partial()), loadOwnTurf, async (req, res) => {
  req.turf.set(req.body);
  if (!hoursOk(req.turf)) return res.status(400).json({ message: hoursMsg.message });
  await req.turf.save();
  res.json({ turf: req.turf });
});

router.delete('/:id', verifyToken, ownerOrAdmin, loadOwnTurf, async (req, res) => {
  // Players who already paid would lose their booking, so refuse.
  if (await Booking.exists({ turf: req.turf._id, status: { $in: ['paid', 'approved'] } })) {
    return res.status(409).json({ message: 'This turf has upcoming paid bookings. Cancel them first.' });
  }
  await Booking.deleteMany({ turf: req.turf._id, paidAt: { $exists: false } });
  await req.turf.deleteOne();
  res.json({ message: 'Turf deleted' });
});

export default router;
