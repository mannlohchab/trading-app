// User management for administrators: create accounts, set passwords, suspend, change roles, delete.
// Every change is written to the audit log in the same transaction.
import { HttpError } from '../../../http/errors';
import { isUniqueViolation } from '../../../db/errors';
import { DrizzleAccountDeletionStore } from '../../identity';
import { DELETION_GRACE_DAYS } from '../../identity/domain/account';
import { decideUserChange, type Role, type UserChange } from '../domain/admin';
import type { DrizzleAdminStore, UserFilter } from '../infrastructure/drizzle-admin.store';

export type Actor = { id: string; email: string | null; sessionId: string };

const notFound = () => new HttpError(404, { error: 'There is no such account.', code: 'NOT_FOUND' });
const deleted = () => new HttpError(409, { error: 'This account was deleted and can no longer be changed.', code: 'ACCOUNT_DELETED' });
const selfChange = () => new HttpError(409, { error: 'You cannot suspend, delete or change the role of your own account.', code: 'SELF_CHANGE' });

export class AdminService {
  constructor(private readonly deps: { store: DrizzleAdminStore; hashPassword: (password: string) => Promise<string>; now: () => Date }) {}

  async users(filter: UserFilter) {
    return { ...(await this.deps.store.listUsers(filter)), limit: filter.limit, offset: filter.offset };
  }

  async user(userId: string) {
    const user = await this.deps.store.userDetail(userId, this.deps.now());
    if (!user) throw notFound();
    return { user, audit: await this.deps.store.audit(20, userId) };
  }

  async createUser(actor: Actor, input: { name: string; email: string; password: string; role: Role }) {
    const passwordHash = await this.deps.hashPassword(input.password);
    try {
      const id = await this.deps.store.transaction(async store => {
        const userId = await store.createUser({ name: input.name, email: input.email, role: input.role, passwordHash, now: this.deps.now() });
        await store.addAudit({ ...by(actor), action: 'user.create', targetUserId: userId, targetEmail: input.email, details: { role: input.role } });
        return userId;
      });
      return this.user(id);
    } catch (error) {
      if (isUniqueViolation(error, 'users_email_lower_uq')) {
        throw new HttpError(409, { error: 'An account with this email already exists (deleted accounts keep theirs).', code: 'EMAIL_TAKEN' });
      }
      throw error;
    }
  }

  async changeUser(actor: Actor, userId: string, change: UserChange) {
    await this.deps.store.transaction(async store => {
      const target = await store.lockAccount(userId);
      if (!target) throw notFound();
      const decision = decideUserChange(actor.id, target, change);
      if (!decision.ok) throw decision.error === 'SELF_CHANGE' ? selfChange() : deleted();
      const { status, role, waivePhone } = decision.set;
      if (!status && !role) return;
      await store.updateUser(userId, { ...(status && { status }), ...(role && { role }), ...(waivePhone && { phoneVerificationWaivedAt: this.deps.now() }) });
      const log = (action: string, details: Record<string, unknown>) =>
        store.addAudit({ ...by(actor), action, targetUserId: userId, targetEmail: target.email, details });
      if (role) await log('user.role', { from: target.role, to: role });
      if (status) {
        const sessionsEnded = status === 'SUSPENDED' ? await store.endSessions(userId) : 0;
        await log('user.status', { from: target.status, to: status, sessionsEnded });
      }
    });
    return this.user(userId);
  }

  /** Sets a new password and signs the account out, except the administrator's own current session. */
  async setPassword(actor: Actor, userId: string, password: string) {
    const passwordHash = await this.deps.hashPassword(password);
    await this.deps.store.transaction(async store => {
      const target = await store.lockAccount(userId);
      if (!target) throw notFound();
      if (target.status === 'DELETED') throw deleted();
      if (!target.email) throw new HttpError(409, { error: 'This account has no email address to sign in with.', code: 'NO_EMAIL' });
      await store.setPassword(userId, passwordHash);
      const sessionsEnded = await store.endSessions(userId, actor.id === userId ? actor.sessionId : undefined);
      await store.addAudit({ ...by(actor), action: 'user.password', targetUserId: userId, targetEmail: target.email, details: { sessionsEnded } });
    });
    return this.user(userId);
  }

  async signOut(actor: Actor, userId: string) {
    await this.deps.store.transaction(async store => {
      const target = await store.lockAccount(userId);
      if (!target) throw notFound();
      const sessionsEnded = await store.endSessions(userId);
      await store.addAudit({ ...by(actor), action: 'user.sign_out', targetUserId: userId, targetEmail: target.email, details: { sessionsEnded } });
    });
    return this.user(userId);
  }

  /** The same deletion a user can ask for: disabled now, purge job queued for the end of the grace period. */
  async deleteUser(actor: Actor, userId: string) {
    if (actor.id === userId) throw selfChange();
    await this.deps.store.transaction(async (store, db) => {
      const target = await store.lockAccount(userId);
      if (!target) throw notFound();
      if (target.status === 'DELETED') throw deleted();
      const now = this.deps.now();
      await new DrizzleAccountDeletionStore(db).requestDeletion({
        userId, expectedStatus: target.status, deactivateAt: now,
        purgeAfter: new Date(now.getTime() + DELETION_GRACE_DAYS * 86_400_000), reason: 'Deleted by an administrator',
      });
      await store.addAudit({ ...by(actor), action: 'user.delete', targetUserId: userId, targetEmail: target.email, details: { from: target.status } });
    });
    return this.user(userId);
  }

  async audit(limit: number) {
    return { entries: await this.deps.store.audit(limit) };
  }

  /** The operator command (`bun run admin:set`): how the first administrator is made. */
  async setRoleByEmail(email: string, role: Role): Promise<'OK' | 'NOT_FOUND' | 'DISABLED'> {
    return this.deps.store.transaction(async store => {
      const userId = await store.findIdByEmail(email.trim().toLowerCase());
      const target = userId && await store.lockAccount(userId);
      if (!target) return 'NOT_FOUND';
      if (role === 'ADMIN' && (target.status === 'SUSPENDED' || target.status === 'DELETED')) return 'DISABLED';
      const activate = role === 'ADMIN' && target.status === 'PENDING_PHONE_VERIFICATION';
      if (target.role === role && !activate) return 'OK';
      await store.updateUser(target.id, { role, ...(activate && { status: 'ACTIVE' as const, phoneVerificationWaivedAt: this.deps.now() }) });
      await store.addAudit({ action: 'user.role', targetUserId: target.id, targetEmail: target.email, details: { from: target.role, to: role } });
      return 'OK';
    });
  }
}

const by = (actor: Actor) => ({ adminId: actor.id, adminEmail: actor.email });
