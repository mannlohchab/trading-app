import { afterAll, beforeAll, expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import { adminAuditLog, authAccounts, backgroundJobs, users } from '../../src/db/schema';
import { client, createTestApp } from '../helpers/test-app';
import { activeUser, pendingUser } from '../helpers/users';

let t: Awaited<ReturnType<typeof createTestApp>>;
beforeAll(async () => { t = await createTestApp(); });
afterAll(() => t.close());

const API = '/api/v1/admin';
const PASSWORD = 'first password 1';
let n = 0;

async function adminUser() {
  const u = await activeUser(t, 'Admin');
  expect(await t.admin.service.setRoleByEmail(u.email.toUpperCase(), 'ADMIN')).toBe('OK');
  return u;
}
async function created(admin: Awaited<ReturnType<typeof adminUser>>, extra: Record<string, unknown> = {}) {
  const email = `made${++n}@example.com`;
  const res = await admin.c.post(`${API}/users`, { name: 'Made User', email, password: PASSWORD, ...extra });
  expect(res.status).toBe(201);
  return { id: res.body.user.id as string, email, body: res.body };
}
async function signIn(email: string, password: string) {
  const c = client(t.app);
  const res = await c.post('/api/v1/auth/sign-in/email', { email, password });
  return { c, status: res.status };
}

test('only administrators get in, on every route', async () => {
  const { c, user } = await activeUser(t);
  const calls = [
    ['get', '/users'], ['post', '/users'], ['get', `/users/${user.id}`], ['patch', `/users/${user.id}`],
    ['post', `/users/${user.id}/password`], ['post', `/users/${user.id}/sign-out`], ['delete', `/users/${user.id}`], ['get', '/audit'],
  ] as const;
  for (const [method, path] of calls) {
    expect((await client(t.app)[method](API + path)).status).toBe(401);
    const res = await c[method](API + path);
    expect([res.status, res.body.code]).toEqual([403, 'ADMIN_ONLY']);
  }
});

test('nobody can sign up as an administrator', async () => {
  const c = client(t.app);
  const email = 'sneaky@example.com';
  await c.post('/api/v1/auth/sign-up/email', { email, password: PASSWORD, name: 'Sneaky', role: 'ADMIN', status: 'ACTIVE' });
  const rows = await t.db.select({ role: users.role, status: users.status }).from(users).where(eq(users.email, email));
  for (const row of rows) expect(row).toEqual({ role: 'USER', status: 'PENDING_PHONE_VERIFICATION' });
});

test('a created user can sign in and use the app at once, without a phone', async () => {
  const admin = await adminUser();
  const email = 'New.Person@Example.com';
  const res = await admin.c.post(`${API}/users`, { name: ' New Person ', email, password: PASSWORD });
  expect(res.status).toBe(201);
  expect(res.body.user).toMatchObject({ name: 'New Person', email: 'new.person@example.com', status: 'ACTIVE', role: 'USER', signInMethods: ['credential'] });
  expect(JSON.stringify(res.body)).not.toContain(PASSWORD);

  const { c, status } = await signIn(email, PASSWORD);
  expect(status).toBe(200);
  expect((await c.get('/api/v1/me/profile')).status).toBe(200);
  expect((await c.get(`${API}/users`)).status).toBe(403);

  const again = await admin.c.post(`${API}/users`, { name: 'Copy', email, password: PASSWORD });
  expect([again.status, again.body.code]).toEqual([409, 'EMAIL_TAKEN']);
  const bad = await admin.c.post(`${API}/users`, { name: '', email: 'nope', password: 'short' });
  expect(bad.status).toBe(400);
  expect(Object.keys(bad.body.fields).sort()).toEqual(['email', 'name', 'password']);
});

test('setting a password replaces the old one and signs the user out', async () => {
  const admin = await adminUser();
  const user = await created(admin);
  const before = await signIn(user.email, PASSWORD);
  expect((await admin.c.post(`${API}/users/${user.id}/password`, { password: 'second password 2' })).status).toBe(200);
  expect((await before.c.get('/api/v1/me/profile')).status).toBe(401);
  expect((await signIn(user.email, PASSWORD)).status).toBe(401);
  expect((await signIn(user.email, 'second password 2')).status).toBe(200);

  const audit = await t.db.select().from(adminAuditLog).where(eq(adminAuditLog.targetUserId, user.id));
  expect(audit.map(a => a.action).sort()).toEqual(['user.create', 'user.password']);
  expect(JSON.stringify(audit)).not.toContain('password 2');
});

test('a password can be added to an account that only had Google sign-in', async () => {
  const admin = await adminUser();
  const [google] = await t.db.insert(users).values({ email: 'google.only@example.com', name: 'G' }).returning();
  await t.db.insert(authAccounts).values({ userId: google!.id, provider: 'google', providerAccountId: 'g-77' });
  const res = await admin.c.post(`${API}/users/${google!.id}/password`, { password: PASSWORD });
  expect(res.body.user.signInMethods.sort()).toEqual(['credential', 'google']);
  expect((await signIn('google.only@example.com', PASSWORD)).status).toBe(200);
});

test('changing your own password here keeps your current session', async () => {
  const admin = await adminUser();
  const other = await signIn(admin.email, 'correct horse battery');
  expect((await admin.c.post(`${API}/users/${admin.user.id}/password`, { password: PASSWORD })).status).toBe(200);
  expect((await admin.c.get(`${API}/users`)).status).toBe(200);
  expect((await other.c.get(`${API}/users`)).status).toBe(401);
});

test('suspending signs the user out and blocks sign-in until reinstated', async () => {
  const admin = await adminUser();
  const user = await created(admin);
  const { c } = await signIn(user.email, PASSWORD);
  expect((await admin.c.patch(`${API}/users/${user.id}`, { status: 'SUSPENDED' })).body.user).toMatchObject({ status: 'SUSPENDED', activeSessions: 0 });
  expect((await c.get('/api/v1/me/profile')).status).toBe(401);
  expect((await signIn(user.email, PASSWORD)).status).toBe(403);
  expect((await admin.c.patch(`${API}/users/${user.id}`, { status: 'ACTIVE' })).body.user.status).toBe('ACTIVE');
  expect((await signIn(user.email, PASSWORD)).status).toBe(200);
});

test('activating a pending sign-up waives the phone; lifting its suspension alone does not', async () => {
  const admin = await adminUser();
  const pending = await pendingUser(t);
  const path = `${API}/users/${pending.user.id}`;
  await admin.c.patch(path, { status: 'SUSPENDED' });
  expect((await admin.c.patch(path, { status: 'ACTIVE' })).body.user.status).toBe('PENDING_PHONE_VERIFICATION');
  expect((await admin.c.patch(path, { status: 'ACTIVE' })).body.user.status).toBe('ACTIVE');
  const { c } = await signIn(pending.email, 'correct horse battery');
  expect((await c.get('/api/v1/me/profile')).status).toBe(200);
});

test('a role change takes effect on the next request', async () => {
  const admin = await adminUser();
  const user = await created(admin);
  const { c } = await signIn(user.email, PASSWORD);
  await admin.c.patch(`${API}/users/${user.id}`, { role: 'ADMIN' });
  expect((await c.get(`${API}/users`)).status).toBe(200);
  await admin.c.patch(`${API}/users/${user.id}`, { role: 'USER' });
  expect((await c.get(`${API}/users`)).status).toBe(403);
});

test('administrators cannot lock themselves out', async () => {
  const { c, user } = await adminUser();
  const path = `${API}/users/${user.id}`;
  for (const res of [await c.patch(path, { role: 'USER' }), await c.patch(path, { status: 'SUSPENDED' }), await c.delete(path)]) {
    expect([res.status, res.body.code]).toEqual([409, 'SELF_CHANGE']);
  }
  expect((await c.get(path)).body.user).toMatchObject({ role: 'ADMIN', status: 'ACTIVE' });
});

test('deleting disables the account, queues the purge and is final', async () => {
  const admin = await adminUser();
  const user = await created(admin);
  expect((await admin.c.delete(`${API}/users/${user.id}`)).body.user.status).toBe('DELETED');
  expect((await signIn(user.email, PASSWORD)).status).toBe(403);
  const jobs = await t.db.select().from(backgroundJobs);
  expect(jobs.filter(j => (j.payload as { userId?: string }).userId === user.id)).toHaveLength(1);
  expect((await admin.c.patch(`${API}/users/${user.id}`, { status: 'ACTIVE' })).body.code).toBe('ACCOUNT_DELETED');
  expect((await admin.c.post(`${API}/users/${user.id}/password`, { password: PASSWORD })).body.code).toBe('ACCOUNT_DELETED');
  expect((await admin.c.get(`${API}/users?query=${user.email}`)).body.total).toBe(0);
  expect((await admin.c.get(`${API}/users?query=${user.email}&status=DELETED`)).body.total).toBe(1);
});

test('the list searches, filters and pages', async () => {
  const admin = await adminUser();
  for (const name of ['Zed One', 'Zed Two', 'Zed 100%']) await created(admin, { name });
  const all = (await admin.c.get(`${API}/users?query=zed&status=&limit=2`)).body;
  expect([all.total, all.users.length]).toEqual([3, 2]);
  expect((await admin.c.get(`${API}/users?query=zed&limit=2&offset=2`)).body.users).toHaveLength(1);
  expect((await admin.c.get(`${API}/users?query=${encodeURIComponent('%')}`)).body.total).toBe(1);
  expect((await admin.c.get(`${API}/users?role=ADMIN&query=zed`)).body.total).toBe(0);
  expect((await admin.c.get(`${API}/users?limit=500`)).status).toBe(400);
  expect((await admin.c.get(`${API}/users/not-an-id`)).status).toBe(404);
  expect((await admin.c.get(`${API}/audit`)).body.entries[0]).toMatchObject({ action: 'user.create', adminEmail: admin.email });
});

test('the command activates a pending account and reports a missing one', async () => {
  const pending = await pendingUser(t);
  expect(await t.admin.service.setRoleByEmail(pending.email, 'ADMIN')).toBe('OK');
  expect((await pending.c.get(`${API}/users`)).status).toBe(200);
  expect(await t.admin.service.setRoleByEmail('nobody@example.com', 'ADMIN')).toBe('NOT_FOUND');
});
