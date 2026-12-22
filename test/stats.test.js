import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, loginAs, User } from './helpers.js';
import Turf from '../src/models/Turf.js';
import Booking from '../src/models/Booking.js';

test('stats for each role', async () => {
  const owner = await loginAs('owner', 'o@x.com');
  const player = await loginAs('player', 'p@x.com');
  const admin = await loginAs('admin', 'a@x.com');
  await loginAs('owner', 'o2@x.com'); // owns nothing, should not affect "owner" numbers

  const ownerId = (await User.findOne({ email: 'o@x.com' }))._id;
  const playerId = (await User.findOne({ email: 'p@x.com' }))._id;
  const turf = await Turf.create({
    name: 'T', location: 'L', sportType: 'football', pricePerHour: 1000,
    openHour: 6, closeHour: 23, image: 'https://x.com/a.jpg', owner: ownerId,
  });

  // Insert bookings directly: 2 earned, 1 refunded, 1 waiting to pay.
  const base = { turf: turf._id, player: playerId, date: '2030-01-01', price: 1000, expiresAt: new Date() };
  await Booking.create([
    { ...base, slot: 6, status: 'paid', paidAt: new Date() },
    { ...base, slot: 7, status: 'completed', paidAt: new Date() },
    { ...base, slot: 8, status: 'cancelled', isActive: false, paidAt: new Date(), refunded: true },
    { ...base, slot: 9, status: 'pending' },
  ]);

  let r = await call('GET', '/stats', null, admin);
  assert.equal(r.body.users, 4);
  assert.deepEqual(r.body.usersByRole, { owner: 2, player: 1, admin: 1 });
  assert.equal(r.body.turfs, 1);
  assert.deepEqual(r.body.bookings, { paid: 1, completed: 1, cancelled: 1, pending: 1 });
  assert.equal(r.body.revenue, 2000, 'refunded money is not revenue');
  assert.equal(r.body.chart.length, 6);
  assert.equal(r.body.chart.at(-1).revenue, 2000, 'this month');
  assert.equal(r.body.chart[0].revenue, 0, 'empty months are 0');

  r = await call('GET', '/stats', null, owner);
  assert.equal(r.body.turfs, 1);
  assert.equal(r.body.bookings.paid, 1, 'one booking waits for approval');
  assert.equal(r.body.revenue, 2000);

  r = await call('GET', '/stats', null, player);
  assert.equal(r.body.spent, 2000);
  assert.equal(r.body.upcoming, 1, 'only the paid, future booking');

  assert.equal((await call('GET', '/stats')).status, 401);
});
