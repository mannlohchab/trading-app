import type { UserGuard } from '../identity';
import { CalendarService, type CalendarOptions } from './application/calendar.service';
import { EarningsService, type EarningsOptions } from './application/earnings.service';
import { DrizzleEconomicEventRepository } from './infrastructure/drizzle-economic-event.repository';
import { calendarRoutes } from './http/calendar.routes';
import type { AppDatabase } from '../../db/types';

export type { CalendarRequest } from './application/calendar.service';
export type { EconomicEventsReader, EconomicEventRecord, EconomicEventFilter, EconomicImpact } from './application/ports';
export function createCalendarModule(deps: CalendarOptions & { requireActiveUser: UserGuard; db: AppDatabase; earnings?: EarningsOptions }) {
  const events = new DrizzleEconomicEventRepository(deps.db);
  const service = new CalendarService({ ...deps, events });
  const earnings = deps.earnings?.apiKey ? new EarningsService(deps.earnings) : undefined;
  return { service, events, earnings, routes: calendarRoutes({ service, earnings, requireActiveUser: deps.requireActiveUser }) };
}
export type CalendarModule = ReturnType<typeof createCalendarModule>;
