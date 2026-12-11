import type { UserGuard } from '../identity';
import { CalendarService, type CalendarOptions } from './application/calendar.service';
import type { EconomicEventRepository } from './application/ports';
import { DrizzleEconomicEventRepository } from './infrastructure/drizzle-economic-event.repository';
import { calendarRoutes } from './http/calendar.routes';
import type { AppDatabase } from '../../db/types';

export type { CalendarRequest } from './application/calendar.service';
export type { EconomicEventsReader, EconomicEventRecord, EconomicEventFilter, EconomicImpact } from './application/ports';
export function createCalendarModule(deps: CalendarOptions & { requireActiveUser: UserGuard; db: AppDatabase }) {
  const events = new DrizzleEconomicEventRepository(deps.db);
  const service = new CalendarService({ ...deps, events });
  return { service, events, routes: calendarRoutes({ service, requireActiveUser: deps.requireActiveUser }) };
}
export type CalendarModule = ReturnType<typeof createCalendarModule>;
