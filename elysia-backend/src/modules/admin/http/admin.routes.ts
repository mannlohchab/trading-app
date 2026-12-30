import { Elysia } from 'elysia';
import { z } from 'zod';
import { HttpError } from '../../../http/errors';
import { parseJson, validationError } from '../../../http/validation';
import type { AuthVariables, UserGuard } from '../../identity';
import { ACCOUNT_STATUSES, PASSWORD_LENGTH } from '../../identity/domain/account';
import type { Actor, AdminService } from '../application/admin.service';
import { ROLES } from '../domain/admin';

const password = z.string()
  .min(PASSWORD_LENGTH.min, `Use at least ${PASSWORD_LENGTH.min} characters.`)
  .max(PASSWORD_LENGTH.max, `Use at most ${PASSWORD_LENGTH.max} characters.`);
const createBody = z.strictObject({
  name: z.string().trim().min(1, 'Enter a name.').max(100, 'Use at most 100 characters.'),
  email: z.string().trim().toLowerCase().max(255).pipe(z.email('Enter a valid email address.')),
  password,
  role: z.enum(ROLES).default('USER'),
});
const passwordBody = z.strictObject({ password });
const changeBody = z.strictObject({ status: z.enum(['ACTIVE', 'SUSPENDED']).optional(), role: z.enum(ROLES).optional() })
  .refine(body => body.status || body.role, 'Give a status or a role to change.');
const listQuery = z.object({
  query: z.string().trim().max(200).optional(),
  status: z.enum(ACCOUNT_STATUSES).optional(),
  role: z.enum(ROLES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

const userId = (params: { id: string }) => {
  if (!z.guid().safeParse(params.id).success) throw new HttpError(404, { error: 'There is no such account.', code: 'NOT_FOUND' });
  return params.id;
};
const actor = ({ user, session }: AuthVariables): Actor => ({ id: user.id, email: user.email ?? null, sessionId: session.id });

/** /api/v1/admin/*: for active accounts with the ADMIN role, read from the database on every request. */
export function adminRoutes(admin: AdminService, requireActiveUser: UserGuard) {
  return new Elysia({ prefix: '/api/v1/admin' })
    .resolve(async ({ request }) => {
      const auth = await requireActiveUser(request);
      if (auth.user.role !== 'ADMIN') throw new HttpError(403, { error: 'This area is for administrators.', code: 'ADMIN_ONLY' });
      return auth;
    })
    .get('/users', c => {
      // A cleared filter arrives as `status=`.
      const parsed = listQuery.safeParse(Object.fromEntries(Object.entries(c.query).filter(([, v]) => v)));
      if (parsed.success) return admin.users(parsed.data);
      return validationError(Object.fromEntries(parsed.error.issues.map(issue => [issue.path.join('.'), issue.message])));
    })
    .post('/users', async c => {
      const body = await parseJson(c.request, createBody);
      return 'response' in body ? body.response : Response.json(await admin.createUser(actor(c), body.data), { status: 201 });
    }, { parse: 'none' })
    .get('/users/:id', c => admin.user(userId(c.params)))
    .patch('/users/:id', async c => {
      const body = await parseJson(c.request, changeBody);
      return 'response' in body ? body.response : admin.changeUser(actor(c), userId(c.params), body.data);
    }, { parse: 'none' })
    .post('/users/:id/password', async c => {
      const body = await parseJson(c.request, passwordBody);
      return 'response' in body ? body.response : admin.setPassword(actor(c), userId(c.params), body.data.password);
    }, { parse: 'none' })
    .post('/users/:id/sign-out', c => admin.signOut(actor(c), userId(c.params)), { parse: 'none' })
    .delete('/users/:id', c => admin.deleteUser(actor(c), userId(c.params)), { parse: 'none' })
    .get('/audit', () => admin.audit(100));
}
