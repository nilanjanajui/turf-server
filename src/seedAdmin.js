// Creates (or promotes) the admin account. Run once: npm run seed:admin
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import User from './models/User.js';

const { MONGODB_URI, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
if (!MONGODB_URI || !ADMIN_EMAIL || !ADMIN_PASSWORD) throw new Error('Set MONGODB_URI, ADMIN_EMAIL, ADMIN_PASSWORD');

await mongoose.connect(MONGODB_URI);
await User.findOneAndUpdate(
  { email: ADMIN_EMAIL.toLowerCase() },
  { name: 'Admin', role: 'admin', isBlocked: false, password: await bcrypt.hash(ADMIN_PASSWORD, 10) },
  { upsert: true }
);
console.log(`Admin ready: ${ADMIN_EMAIL}`);
await mongoose.disconnect();
