import { date, index, integer, pgTable, primaryKey, uuid } from 'drizzle-orm/pg-core';
import { users } from '../identity/users';
import { replaySessions } from './replay-sessions';

/** Time the trader spent actively replaying a session, one row per session and UTC day. */
export const replayActivity = pgTable(
  'replay_activity',
  {
    sessionId: uuid().notNull().references(() => replaySessions.id, { onDelete: 'cascade' }),
    userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }),
    day: date({ mode: 'string' }).notNull(),
    activeMs: integer().notNull().default(0),
  },
  t => [primaryKey({ columns: [t.sessionId, t.day] }), index('replay_activity_user_idx').on(t.userId, t.day)],
);
