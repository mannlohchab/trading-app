import { relations } from 'drizzle-orm';
import { users } from '../schema/identity';
import { replaySessions, replayTrades } from '../schema/replay';

export const replaySessionsRelations = relations(replaySessions, ({ one, many }) => ({
  user: one(users, { fields: [replaySessions.userId], references: [users.id] }),
  trades: many(replayTrades),
}));

export const replayTradesRelations = relations(replayTrades, ({ one }) => ({
  session: one(replaySessions, { fields: [replayTrades.sessionId], references: [replaySessions.id] }),
  user: one(users, { fields: [replayTrades.userId], references: [users.id] }),
}));
