import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { OAuth2Client } from 'google-auth-library';
import User from '../models/User.js';
import { verifyToken } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';

const router = Router();
const googleClient = new OAuth2Client();
const WEEK = 7 * 24 * 60 * 60 * 1000;

// The token lives in an httpOnly cookie: browser JS cannot read it, so an XSS
// bug cannot steal it. The client calls the API through a Next.js rewrite
// (same domain), which is why sameSite 'lax' is enough.
function sendToken(res, user) {
  const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, {
    expiresIn: '7d',
  });
  res.cookie('token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: WEEK,
  });
  const { password, ...safeUser } = user.toObject();
  res.json({ user: safeUser });
}

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters'),
  email: z.email('Invalid email'),
  password: z
    .string()
    .min(6, 'Password must be at least 6 characters')
    .regex(/[A-Z]/, 'Password needs an uppercase letter')
    .regex(/[0-9]/, 'Password needs a number'),
  // Nobody can register as admin; only an admin can promote a user.
  role: z.enum(['player', 'owner']).default('player'),
});

router.post('/register', validate(registerSchema), async (req, res) => {
  const { name, email, password, role } = req.body;
  if (await User.exists({ email })) {
    return res.status(409).json({ message: 'Email already registered' });
  }
  const user = await User.create({ name, email, role, password: await bcrypt.hash(password, 10) });
  sendToken(res, user);
});

const loginSchema = z.object({ email: z.email(), password: z.string().min(1) });

router.post('/login', validate(loginSchema), async (req, res) => {
  const user = await User.findOne({ email: req.body.email.toLowerCase() }).select('+password');
  // Same message for wrong email and wrong password, so attackers can't probe emails.
  if (!user?.password || !(await bcrypt.compare(req.body.password, user.password))) {
    return res.status(401).json({ message: 'Wrong email or password' });
  }
  if (user.isBlocked) return res.status(403).json({ message: 'Your account is blocked' });
  sendToken(res, user);
});

// The client gets an ID token from Google; we verify it with Google's keys,
// then issue our own JWT exactly like a normal login.
router.post('/google', validate(z.object({ credential: z.string().min(1) })), async (req, res) => {
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: req.body.credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    payload = ticket.getPayload();
  } catch {
    return res.status(401).json({ message: 'Google login failed' });
  }
  if (!payload.email_verified) return res.status(401).json({ message: 'Google email not verified' });

  let user = await User.findOne({ email: payload.email });
  if (!user) user = await User.create({ name: payload.name, email: payload.email, photo: payload.picture });
  if (user.isBlocked) return res.status(403).json({ message: 'Your account is blocked' });
  sendToken(res, user);
});

router.post('/logout', (req, res) => {
  res.clearCookie('token', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' });
  res.json({ message: 'Logged out' });
});

// Used by the client on page load to know who is logged in.
router.get('/me', verifyToken, (req, res) => res.json({ user: req.user }));

export default router;
