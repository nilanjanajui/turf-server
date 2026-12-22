import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import User, { ROLES } from '../models/User.js';
import { verifyToken, verifyAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = Router();

// Every route in this file is admin-only.
router.use(verifyToken, verifyAdmin);

// GET /api/users?search=&role=&page=1&limit=10
router.get('/', async (req, res) => {
  const { search, role } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));

  const filter = {};
  if (role && ROLES.includes(role)) filter.role = role;
  if (search) {
    // Escape regex characters so user input can't break or slow the query.
    const safe = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [{ name: { $regex: safe, $options: 'i' } }, { email: { $regex: safe, $options: 'i' } }];
  }

  const [users, total] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    User.countDocuments(filter),
  ]);
  res.json({ users, total, page, totalPages: Math.ceil(total / limit) });
});

const updateSchema = z
  .object({ role: z.enum(ROLES).optional(), isBlocked: z.boolean().optional() })
  .refine((b) => b.role !== undefined || b.isBlocked !== undefined, 'Send role or isBlocked');

// PATCH /api/users/:id  body: { role } and/or { isBlocked }
router.patch('/:id', validate(updateSchema), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Invalid id' });
  // Stops an admin from locking themselves out by mistake.
  if (req.params.id === req.user.id) {
    return res.status(400).json({ message: 'You cannot change your own role or block yourself' });
  }
  const user = await User.findByIdAndUpdate(req.params.id, req.body, { returnDocument: 'after', runValidators: true });
  if (!user) return res.status(404).json({ message: 'User not found' });
  res.json({ user });
});

export default router;
