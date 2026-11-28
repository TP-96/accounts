// Bug bash, round 8: changing your password signs out your other devices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { client } from './harness.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('bugbash 8: a new password signs out every other phone and browser, but not this one', async () => {
  const email = `pw.${Date.now()}@feature.test`;
  const laptop = client();
  assert.equal((await laptop.post('/auth/register', { name: 'Pat', email, password: 'firstpass1' })).status, 201);
  const phone = client();
  assert.equal((await phone.post('/auth/login', { email, password: 'firstpass1' })).status, 200);
  await sleep(1100); // sessions are stamped to the second
  const change = await laptop.patch('/me', { currentPassword: 'firstpass1', newPassword: 'secondpass2' });
  assert.equal(change.status, 200);
  assert.equal((await laptop.get('/me')).data.user?.email, email, 'the device that changed it stays signed in');
  assert.equal((await phone.get('/me')).data.user, null, 'the other device is signed out');
  assert.equal((await phone.post('/auth/login', { email, password: 'secondpass2' })).status, 200);
  assert.equal((await phone.get('/me')).data.user?.email, email, 'and can sign in again with the new password');
  // Changing only your name doesn't sign anyone out.
  await laptop.patch('/me', { name: 'Patty' });
  assert.equal((await phone.get('/me')).data.user?.name, 'Patty');
});
