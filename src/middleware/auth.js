import jwt from 'jsonwebtoken';
import User from '../models/User.js';

// Reads the JWT from the httpOnly cookie, verifies it, and loads the user.
// We load the user from the DB (not just trust the token) so a blocked user
// or a role change takes effect immediately, not when the token expires.
export async function verifyToken(req, res, next) {
  const token = req.cookies?.token;
  if (!token) return res.status(401).json({ message: 'Not logged in' });

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ message: 'Invalid or expired token' });
  }

  const user = await User.findById(payload.id);
  if (!user) return res.status(401).json({ message: 'User not found' });
  if (user.isBlocked) return res.status(403).json({ message: 'Your account is blocked' });

  req.user = user;
  next();
}

// Use after verifyToken. Example: verifyRole('owner', 'admin')
export const verifyRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : res.status(403).json({ message: 'Forbidden' });

export const verifyAdmin = verifyRole('admin');
export const verifyOwner = verifyRole('owner');
export const verifyPlayer = verifyRole('player');
