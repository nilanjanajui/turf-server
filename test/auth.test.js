import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.JWT_SECRET = 'test-secret';
const { default: app } = await import('../src/app.js');
const { default: User } = await import('../src/models/User.js');

let mongo, server, base;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  server = app.listen(0);
  base = `http://localhost:${server.address().port}/api`;
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

// Small helper: sends JSON, returns { status, body, cookie }.
async function call(method, path, body, cookie) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

test('register, login, roles and blocking', async () => {
  // validation
  let r = await call('POST', '/auth/register', { name: 'A', email: 'bad', password: '1' });
  assert.equal(r.status, 400);

  // nobody can self-register as admin
  r = await call('POST', '/auth/register', { name: 'Hacker', email: 'h@x.com', password: 'Pass123', role: 'admin' });
  assert.equal(r.status, 400);

  r = await call('POST', '/auth/register', { name: 'Player', email: 'p@x.com', password: 'Pass123' });
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, 'player');
  assert.equal(r.body.user.password, undefined);
  const playerCookie = r.cookie;

  r = await call('POST', '/auth/register', { name: 'Player', email: 'p@x.com', password: 'Pass123' });
  assert.equal(r.status, 409);

  r = await call('POST', '/auth/login', { email: 'p@x.com', password: 'Wrong123' });
  assert.equal(r.status, 401);

  r = await call('GET', '/auth/me', null, playerCookie);
  assert.equal(r.body.user.email, 'p@x.com');

  // valid token, wrong role -> 403
  r = await call('GET', '/users', null, playerCookie);
  assert.equal(r.status, 403);
  r = await call('GET', '/users');
  assert.equal(r.status, 401);

  // make an admin directly in the DB (like the seed script does)
  await call('POST', '/auth/register', { name: 'Admin', email: 'a@x.com', password: 'Pass123' });
  await User.updateOne({ email: 'a@x.com' }, { role: 'admin' });
  const adminCookie = (await call('POST', '/auth/login', { email: 'a@x.com', password: 'Pass123' })).cookie;

  r = await call('GET', '/users?search=play', null, adminCookie);
  assert.equal(r.body.total, 1);

  const playerId = r.body.users[0]._id;
  r = await call('PATCH', `/users/${playerId}`, { role: 'owner' }, adminCookie);
  assert.equal(r.body.user.role, 'owner');

  // blocking cuts off the existing token immediately, and login too
  await call('PATCH', `/users/${playerId}`, { isBlocked: true }, adminCookie);
  r = await call('GET', '/auth/me', null, playerCookie);
  assert.equal(r.status, 403);
  r = await call('POST', '/auth/login', { email: 'p@x.com', password: 'Pass123' });
  assert.equal(r.status, 403);
});
