import { index, pgTable, uuid, varchar } from 'drizzle-orm/pg-core';
import { createdAt, id, jsonObject } from '../columns';
import { users } from '../identity/users';

/**
 * What administrators did in the admin panel. Rows are only ever added. Email addresses are copied
 * in so an entry still reads after an account is purged. Never holds a password.
 */
export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: id(),
    /** Null for changes made with `bun run admin:set`. */
    adminId: uuid().references(() => users.id, { onDelete: 'set null' }),
    adminEmail: varchar({ length: 255 }),
    /** user.create, user.password, user.status, user.role, user.sign_out, user.delete */
    action: varchar({ length: 50 }).notNull(),
    targetUserId: uuid().references(() => users.id, { onDelete: 'set null' }),
    targetEmail: varchar({ length: 255 }),
    details: jsonObject(),
    createdAt: createdAt(),
  },
  t => [
    index('admin_audit_log_created_idx').on(t.createdAt.desc().nullsFirst()),
    index('admin_audit_log_target_created_idx').on(t.targetUserId, t.createdAt.desc().nullsFirst()),
  ],
);

export type AdminAuditEntry = typeof adminAuditLog.$inferSelect;
