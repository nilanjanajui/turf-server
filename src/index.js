import mongoose from 'mongoose';
import app from './app.js';

for (const key of ['MONGODB_URI', 'JWT_SECRET', 'CLIENT_URL', 'STRIPE_SECRET_KEY']) {
  if (!process.env[key]) throw new Error(`Missing env variable: ${key}`);
}

await mongoose.connect(process.env.MONGODB_URI);
console.log('MongoDB connected');

const port = process.env.PORT || 5000;
app.listen(port, () => console.log(`Server running on port ${port}`));
