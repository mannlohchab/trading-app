# Calendar Integration Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the Calendar tab's fictional schedule with an authenticated weekly economic calendar matching the app.

**Architecture:** A Hono calendar module normalizes and caches one public weekly feed. The shared authenticated client loads the resulting contract; a virtualized agenda filters it locally. Demo fixtures remain behind the existing demo switch.

**Tech Stack:** Bun, Hono, TypeScript, Expo SDK 58, React Query, React Native.

**Spec:** `docs/superpowers/specs/2026-11-22-calendar-integration-design.md`

## Global Constraints

- Preserve existing user edits and the current Calendar navigation entry.
- No paid provider, new dependencies, migrations, deployment or generated live dates.
- Missing values remain null; zero is preserved.
- One-hour process cache; stale data expires after 24 hours.

## Review Focus

- Local midnight can move an event to a different date: test grouping in Asia/Kolkata and America/New_York.
- Holiday timestamps must not be shown as exact release times: test holiday normalization.
- Feed failures must not create retry storms: test cold-cache and stale-cache cooldowns.
- Filter changes must never turn a transport error into an empty success: review screen states.
- A weekly rollover must not mislabel older events as this week's upcoming releases: show supplied date range and stale status.

### Task 1: Calendar API

**Files:** Create `backend/src/modules/calendar/{domain/calendar.ts,application/calendar.service.ts,http/calendar.routes.ts,index.ts}` and `backend/tests/calendar/{provider.test.ts,api.test.ts}`. Modify `backend/src/{app.ts,composition.ts}` and `backend/tests/helpers/test-app.ts`.

**Interfaces:** `CalendarService({ request?, now? }).getWeek(): Promise<CalendarFeed>`; `createCalendarModule({ requireActiveUser, request?, now? })` returns routes/service. Feed uses the existing economic event shape with source/fetchedAt/stale/isDemo metadata.

- [x] Add failing tests for normalization, zero/null, holidays, malformed feeds, stable IDs, shared fetches, retry cooldown, stale expiry and session protection.
- [x] Run `bun test tests/calendar` in backend; verify failures identify missing implementation.
- [x] Implement and wire the module, with fixed upstream URL and timeout.
- [x] Run calendar tests and backend typecheck; expect pass.

### Task 2: Native calendar screen

**Files:** Replace `app/src/lib/financialCalendar.ts`; create `app/src/lib/calendarApi.ts`, `app/src/components/calendar/CalendarEventCard.tsx`, `app/tests/financial-calendar.test.mjs`; update `app/src/app/(tabs)/calendar.tsx` and `app/src/lib/demoData.ts`.

**Interfaces:** Pure `eventDay`, `calendarSections` and `filterCalendarEvents` functions consume `EconomicCalendarEvent` records. `fetchFinancialCalendar(signal?)` calls `/api/v1/calendar` through the shared API client.

- [x] Add failing date-boundary, search/impact/day filtering and explicit demo-route tests; run with `node --experimental-strip-types --test tests/financial-calendar.test.mjs`.
- [x] Implement data helpers and the API bridge; preserve the existing demo endpoints.
- [x] Build the agenda with shared app components, date chips, source/refresh states, source links and responsive event cards.
- [x] Run helper tests, app lint and app/backend typechecks; expect pass or document unrelated baseline failures.

### Task 3: Verify and document

**Files:** Update app/backend README calendar documentation and this progress record.

- [x] Run backend and client suites; inspect any failures and compare with baseline where needed.
- [x] Verify the real provider against the normalization contract and export the web app if available.
- [x] Review the scoped changes and fix material integration problems.

## Execution record

User confirmation is treated as authorization to implement the recommended integration. Work stays in the current workspace because the target calendar files and navigation changes are already uncommitted user work. No branch change or commit will capture unrelated changes. Implementation runs inline.

## Verification results

- Backend: `bun test` outside the workspace sandbox — 395 pass, 7 skip, 0 fail. Initial sandbox run blocked worker isolation and local sockets; rerun with approval passed. Calendar tests: 9 pass. Backend typecheck passes.
- Client: `bun test tests` — 141 pass, 0 fail. Node's test runner cannot resolve extensionless imports in the existing chart-indicators and chart-zoom tests; Bun resolves the repository's imports and passes both.
- App typecheck and scoped ESLint (screen, card, helpers, API bridge and demo adapter) pass. Whole-app lint reports 25 errors and 6 warnings in existing AI, Community, MorningDecodeCard, TradingChart, SwipeButton and color/live-market hook code, outside this implementation.
- Expo web export succeeds. Playwright verified 390px, 320px and 1280px layouts, search, composed impact filters, Today/full-week selection, no horizontal overflow and no browser page errors using explicit demo mode. Screenshots: `/tmp/trading-calendar-mobile.png`, `/tmp/trading-calendar-small.png`, `/tmp/trading-calendar-desktop.png`. Native device rendering was not exercised.
- Live provider payload: all 75 events normalize. Real JPY holiday timestamp crossed the feed's offset date; a failing regression test drove conversion to the affected market's local holiday date.
- Fresh read-only review found one minor issue: a Friday-ending schedule does not prove the next week is unpublished. Changed the warning to the factual “All events in this published schedule are before today.”
- No commit, deployment, migration, dependency installation or provider credential required.
