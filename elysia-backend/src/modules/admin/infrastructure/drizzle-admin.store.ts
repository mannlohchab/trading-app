// Everything the admin panel reads and writes in Postgres.
import { and, count, desc, eq, gt, ilike, inArray, isNull, max, ne, or } from 'drizzle-orm';
import { adminAuditLog, authAccounts, users, userSessions } from '../../../db/schema';
import type { AppDatabase } from '../../../db/types';
import type { AccountStatus } from '../../identity/domain/account';
import type { Role } from '../domain/admin';

export type UserFilter = { query?: string; status?: AccountStatus; role?: Role; limit: number; offset: number };
export type AuditInput = Pick<typeof adminAuditLog.$inferInsert, 'adminId' | 'adminEmail' | 'action' | 'targetUserId' | 'targetEmail' | 'details'>;

const columns = {
  id: users.id, name: users.name, email: users.email, username: users.username, phoneNumber: users.phoneNumber,
  phoneVerified: users.phoneNumberVerified, status: users.status, role: users.role, createdAt: users.createdAt, deletedAt: users.deletedAt,
};

export class DrizzleAdminStore {
  constructor(private readonly db: AppDatabase) {}

  /** Runs `work` in one transaction, so a change and its audit entry are saved together or not at all. */
  transaction<T>(work: (store: DrizzleAdminStore, db: AppDatabase) => Promise<T>): Promise<T> {
    return this.db.transaction(tx => work(new DrizzleAdminStore(tx), tx));
  }

  async listUsers({ query, status, role, limit, offset }: UserFilter) {
    const pattern = query && `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
    const where = and(
      pattern ? or(ilike(users.email, pattern), ilike(users.name, pattern), ilike(users.username, pattern), ilike(users.phoneNumber, pattern)) : undefined,
      status ? eq(users.status, status) : ne(users.status, 'DELETED'),
      role ? eq(users.role, role) : undefined,
    );
    const [rows, [total]] = await Promise.all([
      this.db.select(columns).from(users).where(where).orderBy(desc(users.createdAt), desc(users.id)).limit(limit).offset(offset),
      this.db.select({ count: count() }).from(users).where(where),
    ]);
    const seen = rows.length
      ? await this.db.select({ userId: userSessions.userId, at: max(userSessions.updatedAt) }).from(userSessions)
        .where(inArray(userSessions.userId, rows.map(r => r.id))).groupBy(userSessions.userId)
      : [];
    const seenAt = new Map(seen.map(s => [s.userId, s.at]));
    return { total: total?.count ?? 0, users: rows.map(row => ({ ...row, lastSeenAt: seenAt.get(row.id) ?? null })) };
  }

  async userDetail(userId: string, now: Date) {
    const [row] = await this.db.select(columns).from(users).where(eq(users.id, userId));
    if (!row) return null;
    const [[sessions], methods] = await Promise.all([
      this.db.select({ active: count(), lastSeenAt: max(userSessions.updatedAt) }).from(userSessions)
        .where(and(eq(userSessions.userId, userId), gt(userSessions.expiresAt, now), isNull(userSessions.revokedAt))),
      this.db.select({ provider: authAccounts.provider }).from(authAccounts).where(eq(authAccounts.userId, userId)),
    ]);
    return { ...row, lastSeenAt: sessions?.lastSeenAt ?? null, activeSessions: sessions?.active ?? 0, signInMethods: methods.map(m => m.provider) };
  }

  /** The account, locked until the transaction ends. */
  async lockAccount(userId: string) {
    const [row] = await this.db
      .select({ id: users.id, email: users.email, status: users.status, role: users.role, phoneVerified: users.phoneNumberVerified, waivedAt: users.phoneVerificationWaivedAt })
      .from(users).where(eq(users.id, userId)).for('update');
    return row ? { id: row.id, email: row.email, status: row.status, role: row.role, phoneVerified: row.phoneVerified, phoneWaived: row.waivedAt !== null } : null;
  }

  /** `email` must be in lower case, which is how Better Auth stores and looks up addresses. */
  async findIdByEmail(email: string) {
    const [row] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, email));
    return row?.id ?? null;
  }

  async createUser(input: { name: string; email: string; role: Role; passwordHash: string; now: Date }) {
    const [user] = await this.db.insert(users)
      .values({ name: input.name, email: input.email, role: input.role, status: 'ACTIVE', phoneVerificationWaivedAt: input.now })
      .returning({ id: users.id });
    await this.setPassword(user!.id, input.passwordHash);
    return user!.id;
  }

  /** Replaces the password, or adds one to an account that only had Google or Apple sign-in. */
  async setPassword(userId: string, passwordHash: string) {
    await this.db.insert(authAccounts)
      .values({ userId, provider: 'credential', providerAccountId: userId, passwordHash })
      .onConflictDoUpdate({ target: [authAccounts.provider, authAccounts.providerAccountId], set: { passwordHash } });
  }

  async updateUser(userId: string, set: { status?: AccountStatus; role?: Role; phoneVerificationWaivedAt?: Date }) {
    await this.db.update(users).set(set).where(eq(users.id, userId));
  }

  /** Signs the account out everywhere (except `keepSessionId`). Returns how many sessions ended. */
  async endSessions(userId: string, keepSessionId?: string) {
    const ended = await this.db.delete(userSessions)
      .where(and(eq(userSessions.userId, userId), keepSessionId ? ne(userSessions.id, keepSessionId) : undefined))
      .returning({ id: userSessions.id });
    return ended.length;
  }

  async addAudit(entry: AuditInput) {
    await this.db.insert(adminAuditLog).values(entry);
  }

  audit(limit: number, targetUserId?: string) {
    return this.db.select().from(adminAuditLog)
      .where(targetUserId ? eq(adminAuditLog.targetUserId, targetUserId) : undefined)
      .orderBy(desc(adminAuditLog.createdAt)).limit(limit);
  }
}
