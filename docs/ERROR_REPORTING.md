# Error reporting (Project Hub)

Frontend errors are sent to Project Hub
(https://project-hub-xi-smoky.vercel.app/projects/femsportiva).

## What is reported

- **Server errors** (`source: "server"`): `frontend/instrumentation.ts`
  (`onRequestError`) reports uncaught errors from page renders, route handlers,
  server actions and the proxy. It includes method, routePath, routeType and
  digest in `context`. The query string and headers are left out.
- **Browser errors** (`source: "web"`): `components/layout/ErrorReporter.tsx`
  (mounted in the root layout) listens to `error` and `unhandledrejection`.
  `app/error.tsx` and `app/global-error.tsx` report errors caught by React
  error boundaries. Events go through `navigator.sendBeacon` (with
  `fetch(..., { keepalive: true })` as a fallback) to the same-origin route
  `/api/client-error`, which validates them and forwards them to the hub.
  - It ignores browser-extension frames, third-party scripts (ads, analytics),
    `ResizeObserver loop`, `Script error.` with no detail, and visitor-side
    network failures.
  - Identical errors are sent once per page load, with at most 10 events per
    page load. The relay allows 20 events/min per IP and 120/min in total.
  - Reporting runs only in production builds.

The browser never talks to the hub directly. As a result the ingest key stays
server-side, the prod CSP needs no new `connect-src` origin, and ad blockers
don't drop the reports.

## Env vars (runtime, `frontend` service)

| Variable | Value |
| --- | --- |
| `HUB_INGEST_KEY` | Femsportiva's ingest key from the hub's project settings. Empty = reporting off. |
| `HUB_INGEST_URL` | Optional. Defaults to `https://project-hub-xi-smoky.vercel.app/api/ingest` in the compose files. |
| `APP_ENV` | Set by compose from `ENVIRONMENT` (`production` / `staging`). |
| `APP_RELEASE` | Git short sha, baked into the image by `make prod-build` / `make staging-build` (`GIT_SHA` build arg). |

None of these are `NEXT_PUBLIC_*`, so changing them needs only a container
restart, not a rebuild. (The release sha does need a rebuild.)

## Enabling it on the VPS

1. Add this to `.env.prod` (and `.env.staging` if you want staging errors too):

   ```
   HUB_INGEST_KEY=<key from the hub>
   ```

2. Rebuild and restart the frontend from the repo root on the VPS:

   ```bash
   git pull
   make prod-build
   ```

   (`make staging-build` for staging.) The rebuild picks up the new code and the
   git sha. To change only the key later, `make prod` is enough.

3. Check: `docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.prod exec frontend printenv HUB_INGEST_KEY`
   should print the key, and new errors should appear on the hub's project page.
