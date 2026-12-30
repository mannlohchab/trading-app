// Admin module: user management for accounts with the ADMIN role.
import type { AppDatabase } from '../../db/types';
import type { UserGuard } from '../identity';
import { AdminService } from './application/admin.service';
import { adminRoutes } from './http/admin.routes';
import { DrizzleAdminStore } from './infrastructure/drizzle-admin.store';

export function createAdminModule(deps: {
  db: AppDatabase;
  requireActiveUser: UserGuard;
  hashPassword: (password: string) => Promise<string>;
  clock?: { now(): Date };
}) {
  const service = new AdminService({
    store: new DrizzleAdminStore(deps.db),
    hashPassword: deps.hashPassword,
    now: () => deps.clock?.now() ?? new Date(),
  });
  return { service, routes: adminRoutes(service, deps.requireActiveUser) };
}

export type AdminModule = ReturnType<typeof createAdminModule>;
