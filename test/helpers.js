// Shared test setup: in-memory MongoDB + the app on a random port.
import { before, after } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.JWT_SECRET = 'test-secret';
process.env.STRIPE_SECRET_KEY = 'sk_test_dummy'; // tests replace Stripe calls with fakes
process.env.CLIENT_URL = 'http://client.test';
const { default: app } = await import('../src/app.js');
export const { default: User } = await import('../src/models/User.js');
export const { stripe } = await import('../src/utils/stripe.js');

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

// Sends JSON, returns { status, body, cookie }.
export async function call(method, path, body, cookie) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

// Registers a user with the given role and returns their login cookie.
export async function loginAs(role, email) {
  await call('POST', '/auth/register', { name: role, email, password: 'Pass123' });
  if (role !== 'player') await User.updateOne({ email }, { role });
  return (await call('POST', '/auth/login', { email, password: 'Pass123' })).cookie;
}
