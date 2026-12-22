import mongoose from 'mongoose';

export const ROLES = ['player', 'owner', 'admin'];

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    // Google users have no password, so it is optional.
    password: { type: String, select: false },
    photo: String,
    role: { type: String, enum: ROLES, default: 'player' },
    isBlocked: { type: Boolean, default: false },
  },
  { timestamps: true }
);

export default mongoose.model('User', userSchema);
