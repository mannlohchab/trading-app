# Calendar integration

The user approved adapting the calendar UI and backend after the initial proposal. Economic releases are the implementation default; crypto schedules need their own verified source and are outside this version.

## Approach

Integrate the existing Calendar tab with a new module in the app's Hono backend. Keep its current navigation entry and use the shared typography, palette, cards, authentication and API client. Reusing the separate Express server would require a second login/API stack; a cosmetic update would leave fictional dates in the live app. Neither fits the request.

Provider verification on 2026-11-22 found that Finance Calendar now requires a key. Use the publicly available Forex Factory weekly JSON feed, verified with 75 events, without adding paid services or credentials. This is the implementer's choice following the approved economic-release direction.

## Behavior and constraints

- GET `/api/v1/calendar` requires the existing ACTIVE-user session.
- Normalize the published weekly feed into dated events, currency, impact, previous, forecast and actual values. Missing values remain null; zero is preserved. Unknown times and holidays must not appear as precise midnight releases.
- Return source, fetchedAt, stale and isDemo metadata. Share one in-flight fetch and a one-hour cache per API process. Back off after failures; serve explicitly stale data for at most 24 hours, then return 503. No fictional fallback outside explicit demo mode.
- Calendar uses a virtualized agenda, week/today/date selection, search and impact filters. Filters run locally over the published week. Show timezone, source, refresh status and source coverage limitations.
- Preserve usable events when a refresh fails. Keep loading, empty and error states distinct. Offer accessible touch targets and layouts that wrap at phone widths and larger font sizes.
- Expo SDK 58; use installed dependencies. No database migration, provider account, subscription, deployment, notification system or historical calendar in this version.

## Verification

Test provider parsing, missing/zero values, stable IDs, timezone boundaries, concurrency, failure cooldown and stale expiry. Exercise the real app's 401/403/200 routes using test authentication. Test local filtering, grouping and demo routing. Run app lint/typecheck, backend typecheck and relevant suites; report unrelated baseline failures explicitly.

Sources checked: https://www.financecalendar.com/api/ and https://nfs.faireconomy.media/ff_calendar_thisweek.json.
