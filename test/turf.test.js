import { test } from 'node:test';
import assert from 'node:assert/strict';
import { call, loginAs } from './helpers.js';

const turf = (over = {}) => ({
  name: 'Green Field',
  location: 'Mirpur, Dhaka',
  sportType: 'football',
  pricePerHour: 1500,
  openHour: 6,
  closeHour: 23,
  image: 'https://example.com/a.jpg',
  ...over,
});

test('turf CRUD, ownership and listing', async () => {
  const owner = await loginAs('owner', 'o1@x.com');
  const otherOwner = await loginAs('owner', 'o2@x.com');
  const player = await loginAs('player', 'p@x.com');
  const admin = await loginAs('admin', 'a@x.com');

  // create: only owners, and only valid data
  let r = await call('POST', '/turfs', turf(), player);
  assert.equal(r.status, 403);
  r = await call('POST', '/turfs', turf({ pricePerHour: -5 }), owner);
  assert.equal(r.status, 400);
  r = await call('POST', '/turfs', turf({ openHour: 20, closeHour: 10 }), owner);
  assert.equal(r.status, 400);
  r = await call('POST', '/turfs', turf({ owner: '000000000000000000000000' }), owner);
  assert.equal(r.status, 400, 'owner must not be accepted from the body');

  r = await call('POST', '/turfs', turf(), owner);
  assert.equal(r.status, 201);
  const id = r.body.turf._id;
  await call('POST', '/turfs', turf({ name: 'Smash Court', sportType: 'badminton', pricePerHour: 800 }), owner);
  await call('POST', '/turfs', turf({ name: 'Cricket Arena', sportType: 'cricket', pricePerHour: 3000, location: 'Uttara' }), otherOwner);

  // listing: public, with search / filter / sort / pagination
  r = await call('GET', '/turfs');
  assert.equal(r.body.total, 3);
  r = await call('GET', '/turfs?search=uttara');
  assert.equal(r.body.turfs[0].name, 'Cricket Arena');
  r = await call('GET', '/turfs?sport=badminton');
  assert.equal(r.body.total, 1);
  r = await call('GET', '/turfs?minPrice=1000&maxPrice=2000');
  assert.equal(r.body.total, 1);
  r = await call('GET', '/turfs?sort=price_asc');
  assert.deepEqual(r.body.turfs.map((t) => t.pricePerHour), [800, 1500, 3000]);
  r = await call('GET', '/turfs?limit=2&page=2');
  assert.equal(r.body.turfs.length, 1);
  assert.equal(r.body.totalPages, 2);
  r = await call('GET', '/turfs?search=(((');
  assert.equal(r.status, 200, 'regex characters are escaped');

  r = await call('GET', `/turfs/${id}`);
  assert.equal(r.body.turf.name, 'Green Field');
  r = await call('GET', '/turfs/mine', null, owner);
  assert.equal(r.body.turfs.length, 2);

  // update/delete: only the owner of that turf (or admin)
  r = await call('PATCH', `/turfs/${id}`, { pricePerHour: 1800 }, otherOwner);
  assert.equal(r.status, 403);
  r = await call('PATCH', `/turfs/${id}`, { closeHour: 3 }, owner);
  assert.equal(r.status, 400, 'close must stay after open');
  r = await call('PATCH', `/turfs/${id}`, { pricePerHour: 1800 }, owner);
  assert.equal(r.body.turf.pricePerHour, 1800);

  r = await call('DELETE', `/turfs/${id}`, null, otherOwner);
  assert.equal(r.status, 403);
  r = await call('DELETE', `/turfs/${id}`, null, admin);
  assert.equal(r.status, 200);
  r = await call('GET', `/turfs/${id}`);
  assert.equal(r.status, 404);
});
