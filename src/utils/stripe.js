import Stripe from 'stripe';

// One shared Stripe client. Uses the secret key, so it lives only on the server.
if (!process.env.STRIPE_SECRET_KEY) throw new Error('Missing env variable: STRIPE_SECRET_KEY');
export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
