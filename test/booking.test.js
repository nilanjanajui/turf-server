import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, loginAs, stripe } from './helpers.js';
import Booking from '../src/models/Booking.js';

// Fake Stripe: remember what we sent, answer with sessions we control.
const sessions = {};
const refunds = [];
let lastCreate;
stripe.checkout.sessions.create = async (params) => {
  lastCreate = params;
  const id = `cs_${Object.keys(sessions).length + 1}`;
  sessions[id] = { id, url: `https://stripe.test/${id}`, status: 'open', expires_at: params.expires_at, payment_status: 'unpaid', metadata: params.metadata };
  return sessions[id];
};
stripe.checkout.sessions.retrieve = async (id) => {
  if (!sessions[id]) throw new Error('No such session');
  return sessions[id];
};
stripe.refunds.create = async (params) => refunds.push(params);

const markPaid = (id, amount) =>
  Object.assign(sessions[id], { status: 'complete', payment_status: 'paid', amount_total: amount, payment_intent: `pi_${id}` });

const DATE = '2030-06-15';

test('booking, double-booking rule, payment and status flow', async () => {
  await Booking.init(); // make sure the unique index exists before racing
  const owner = await loginAs('owner', 'o@x.com');
  const owner2 = await loginAs('owner', 'o2@x.com');
  const p1 = await loginAs('player', 'p1@x.com');
  const p2 = await loginAs('player', 'p2@x.com');
  const admin = await loginAs('admin', 'a@x.com');

  const turfId = (
    await call('POST', '/turfs', {
      name: 'Green Field', location: 'Mirpur', sportType: 'football', pricePerHour: 1500,
      openHour: 6, closeHour: 23, image: 'https://example.com/a.jpg',
    }, owner)
  ).body.turf._id;
  const book = (cookie, slot, date = DATE) => call('POST', '/bookings', { turfId, date, slot }, cookie);

  // --- booking rules
  assert.equal((await book(owner, 18)).status, 403, 'only players book');
  assert.equal((await book(p1, 3)).status, 400, 'outside opening hours');
  assert.equal((await book(p1, 18, '2020-01-01')).status, 400, 'past date');
  assert.equal((await book(p1, 18, '2030-02-30')).status, 400, 'not a real date');

  let r = await book(p1, 18);
  assert.equal(r.status, 201);
  assert.equal(r.body.booking.price, 1500, 'price comes from the turf');
  const b1 = r.body.booking._id;
  assert.equal((await book(p2, 18)).status, 409, 'slot taken');

  // two players at the same moment: exactly one wins
  const race = await Promise.all([book(p1, 19), book(p2, 19)]);
  assert.deepEqual(race.map((x) => x.status).sort(), [201, 409]);

  r = await call('GET', `/bookings/booked-slots?turf=${turfId}&date=${DATE}`);
  assert.deepEqual(r.body.slots.sort(), [18, 19]);

  // --- payment
  assert.equal((await call('POST', '/payments/checkout', { bookingId: b1 }, p2)).status, 403);
  r = await call('POST', '/payments/checkout', { bookingId: b1 }, p1);
  assert.equal(r.body.url, 'https://stripe.test/cs_1');
  assert.equal(lastCreate.line_items[0].price_data.unit_amount, 150000);
  r = await call('POST', '/payments/checkout', { bookingId: b1 }, p1);
  assert.equal(r.body.url, 'https://stripe.test/cs_1', 'open session is reused');

  assert.equal((await call('POST', '/payments/verify', { sessionId: 'cs_1' }, p1)).status, 400, 'not paid yet');
  markPaid('cs_1', 1000);
  assert.equal((await call('POST', '/payments/verify', { sessionId: 'cs_1' }, p1)).status, 400, 'wrong amount');
  markPaid('cs_1', 150000);
  assert.equal((await call('POST', '/payments/verify', { sessionId: 'cs_1' }, p2)).status, 403);
  r = await call('POST', '/payments/verify', { sessionId: 'cs_1' }, p1);
  assert.equal(r.body.booking.status, 'paid');
  r = await call('POST', '/payments/verify', { sessionId: 'cs_1' }, p1);
  assert.equal(r.status, 200, 'verifying twice is safe');

  // --- status flow: each role can only make its own moves
  const setStatus = (id, status, cookie) => call('PATCH', `/bookings/${id}/status`, { status }, cookie);
  assert.equal((await setStatus(b1, 'cancelled', p1)).status, 400, 'player cannot cancel after paying');
  assert.equal((await setStatus(b1, 'approved', p1)).status, 400);
  assert.equal((await setStatus(b1, 'approved', owner2)).status, 403, 'not their turf');
  assert.equal((await setStatus(b1, 'completed', owner)).status, 400, 'must approve first');
  assert.equal((await setStatus(b1, 'approved', owner)).body.booking.status, 'approved');
  assert.equal((await setStatus(b1, 'completed', owner)).body.booking.status, 'completed');
  assert.equal((await call('DELETE', `/bookings/${b1}`, null, p1)).status, 400, 'paid bookings are records');

  // --- owner declines a paid booking: refund + slot is free again
  const b2 = (await book(p1, 20)).body.booking._id;
  await call('POST', '/payments/checkout', { bookingId: b2 }, p1);
  markPaid('cs_2', 150000);
  await call('POST', '/payments/verify', { sessionId: 'cs_2' }, p1);
  r = await setStatus(b2, 'cancelled', owner);
  assert.equal(r.body.booking.refunded, true);
  assert.deepEqual(refunds.at(-1), { payment_intent: 'pi_cs_2' });
  assert.equal((await book(p2, 20)).status, 201, 'cancelled slot can be booked again');

  // --- an unpaid hold that ran out frees the slot
  const b3 = (await book(p1, 21)).body.booking._id;
  await Booking.updateOne({ _id: b3 }, { expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await book(p2, 21)).status, 201);
  assert.equal((await call('POST', '/payments/checkout', { bookingId: b3 }, p1)).status, 400, 'expired hold was cancelled');

  // paid too late: hold ran out and someone else took the slot -> automatic refund
  const late = (await book(p1, 8)).body.booking._id;
  await call('POST', '/payments/checkout', { bookingId: late }, p1); // creates cs_3
  await Booking.updateOne({ _id: late }, { expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await book(p2, 8)).status, 201);
  markPaid('cs_3', 150000);
  r = await call('POST', '/payments/verify', { sessionId: 'cs_3' }, p1);
  assert.equal(r.status, 409);
  assert.deepEqual(refunds.at(-1), { payment_intent: 'pi_cs_3' });

  // player cancels and deletes their own unpaid booking
  const b4 = (await book(p1, 22)).body.booking._id;
  assert.equal((await setStatus(b4, 'cancelled', p1)).body.booking.status, 'cancelled');
  assert.equal((await call('DELETE', `/bookings/${b4}`, null, p1)).status, 200);

  // --- lists
  r = await call('GET', '/bookings/my', null, p1);
  assert.ok(r.body.bookings.every((b) => b.turf.name === 'Green Field'));
  r = await call('GET', '/bookings/owner?status=completed', null, owner);
  assert.equal(r.body.bookings.length, 1);
  assert.equal((await call('GET', '/bookings', null, p1)).status, 403);
  r = await call('GET', '/bookings?paid=true', null, admin);
  assert.equal(r.body.total, 2);

  // --- a turf with paid bookings cannot be deleted
  const b5 = (await book(p2, 7)).body.booking._id;
  await call('POST', '/payments/checkout', { bookingId: b5 }, p2);
  markPaid('cs_4', 150000);
  await call('POST', '/payments/verify', { sessionId: 'cs_4' }, p2);
  assert.equal((await call('DELETE', `/turfs/${turfId}`, null, owner)).status, 409);
});
