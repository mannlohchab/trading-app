// Journal module: Notion-style trading journals. Each journal is a page (cover, icon, title,
// description) with a table whose columns the user defines (text, number, date, select, tags,
// checkbox, link, pictures); rows and trade screenshots live in Postgres.
import type { AppDatabase } from '../../db/types';
import type { UserGuard } from '../identity';
import { JournalService } from './application/journal.service';
import { journalRoutes } from './http/journal.routes';
import { DrizzleJournalRepository } from './infrastructure/drizzle-journal.repository';

export type { JournalService } from './application/journal.service';

export function createJournalModule(deps: { db: AppDatabase; requireActiveUser: UserGuard }) {
  const service = new JournalService({ repository: new DrizzleJournalRepository(deps.db) });
  return { service, routes: journalRoutes({ service, requireActiveUser: deps.requireActiveUser }) };
}

export type JournalModule = ReturnType<typeof createJournalModule>;
