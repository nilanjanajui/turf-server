import mongoose from 'mongoose';

export const SPORTS = ['football', 'cricket', 'badminton', 'tennis', 'basketball'];

const turfSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    location: { type: String, required: true, trim: true },
    sportType: { type: String, enum: SPORTS, required: true },
    pricePerHour: { type: Number, required: true, min: 0 },
    // Bookable hours, 24h clock: openHour 6, closeHour 23 = slots 6:00 to 22:00.
    openHour: { type: Number, required: true, min: 0, max: 23 },
    closeHour: { type: Number, required: true, min: 1, max: 24 },
    image: { type: String, required: true },
    description: { type: String, default: '' },
    owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

export default mongoose.model('Turf', turfSchema);
