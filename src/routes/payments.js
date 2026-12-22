import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Booking from '../models/Booking.js';
import { verifyToken, verifyPlayer } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { stripe } from '../utils/stripe.js';

const router = Router();
router.use(verifyToken, verifyPlayer);

const CHECKOUT_MINUTES = 30; // Stripe's minimum lifetime for a Checkout session

// Step 1: player starts paying for their pending booking.
// Returns a Stripe-hosted payment page URL; the client redirects there.
router.post(
  '/checkout',
  validate(z.object({ bookingId: z.string().refine(mongoose.isValidObjectId, 'Invalid id') })),
  async (req, res) => {
    const booking = await Booking.findById(req.body.bookingId).populate('turf', 'name');
    if (!booking) return res.status(404).json({ message: 'Booking not found' });
    if (!booking.player.equals(req.user._id)) return res.status(403).json({ message: 'Not your booking' });
    if (booking.status !== 'pending') return res.status(400).json({ message: `Booking is already ${booking.status}` });
    if (booking.expiresAt < new Date()) {
      return res.status(410).json({ message: 'Your hold on this slot expired. Please book again.' });
    }

    // Clicking "Pay" twice reuses the open session, so nobody can pay twice.
    if (booking.stripeSessionId) {
      const old = await stripe.checkout.sessions.retrieve(booking.stripeSessionId);
      if (old.status === 'open') return res.json({ url: old.url });
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: 'bdt',
            unit_amount: booking.price * 100, // Stripe counts in poisha
            product_data: { name: `${booking.turf.name}: ${booking.date}, ${booking.slot}:00-${booking.slot + 1}:00` },
          },
        },
      ],
      customer_email: req.user.email,
      metadata: { bookingId: booking.id },
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_MINUTES * 60,
      success_url: `${process.env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${process.env.CLIENT_URL}/dashboard/player/bookings`,
    });

    // Hold the slot exactly as long as the payment page can still be paid.
    booking.stripeSessionId = session.id;
    booking.expiresAt = new Date(session.expires_at * 1000);
    await booking.save();
    res.json({ url: session.url });
  }
);

// Step 2: Stripe sends the player back to /payment/success?session_id=...
// The client posts that id here and we ask STRIPE whether it was paid.
// We never trust the browser saying "I paid".
// shortcut: if the player closes the tab before this call, the booking stays
// pending until they retry; add a Stripe webhook when there is a public server URL.
router.post('/verify', validate(z.object({ sessionId: z.string().min(1) })), async (req, res) => {
  let session;
  try {
    session = await stripe.checkout.sessions.retrieve(req.body.sessionId);
  } catch {
    return res.status(400).json({ message: 'Invalid payment session' });
  }

  const booking = await Booking.findById(session.metadata?.bookingId);
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  if (!booking.player.equals(req.user._id)) return res.status(403).json({ message: 'Not your booking' });
  if (booking.paidAt) return res.json({ booking }); // already verified (page refreshed)
  if (session.payment_status !== 'paid') return res.status(400).json({ message: 'Payment not completed' });
  if (session.amount_total !== booking.price * 100) return res.status(400).json({ message: 'Amount mismatch' });

  // Only a still-pending booking can become paid. Doing check + update in one
  // query means two verify calls at once cannot both succeed.
  const paid = await Booking.findOneAndUpdate(
    { _id: booking._id, status: 'pending' },
    { status: 'paid', paidAt: new Date(), paymentIntentId: session.payment_intent },
    { returnDocument: 'after' }
  );
  if (paid) return res.json({ booking: paid });

  // The hold ran out and the booking was cancelled while they were paying: refund.
  const latest = await Booking.findById(booking._id);
  if (latest.paidAt) return res.json({ booking: latest });
  await stripe.refunds.create({ payment_intent: session.payment_intent });
  latest.refunded = true;
  latest.paymentIntentId = session.payment_intent;
  await latest.save();
  res.status(409).json({ message: 'Your slot hold expired before payment finished. The money has been refunded.' });
});

export default router;
