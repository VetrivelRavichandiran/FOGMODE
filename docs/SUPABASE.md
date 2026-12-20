# Supabase setup (alternative to AWS)

Use this path when you do not have an AWS account. Supabase provides the database and, optionally, user authentication. The backend runs as a normal Node.js server.

## 1. Create a Supabase project

1. Create a project at https://supabase.com.
2. Open SQL Editor and run `supabase/migrations/0001_fogmode.sql`.
3. Copy these values from Project Settings -> API:
   - Project URL -> `SUPABASE_URL` / `VITE_SUPABASE_URL`
   - `anon` public key -> `VITE_SUPABASE_ANON_KEY`
   - `service_role` secret key -> `SUPABASE_SERVICE_ROLE_KEY` (server only)
   - JWT Secret -> `SUPABASE_JWT_SECRET`

## 2. Backend environment (`services/backend/.env`)

```
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SERVICE_ROLE_KEY=<service role key>
SUPABASE_JWT_SECRET=<jwt secret>
ADMIN_EMAILS=you@example.com
RAILRADAR_API_KEY=<your key>
ALLOW_DEV_AUTH=false
ALLOW_PASSWORD_AUTH=false
FOGMODE_LOCAL=0
```

With `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set, the backend uses Supabase Postgres instead of DynamoDB. With `SUPABASE_JWT_SECRET` set, it verifies Supabase Auth tokens.

## 3. Frontend environment (`web/.env.local` or `web/.env.production`)

```
VITE_API_URL=http://127.0.0.1:8787
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon public key>
```

With both Supabase values set, the web app uses Supabase Auth. Leave them empty to use the local password flow.

## 4. Auth settings

For the simplest first run, open Supabase Auth -> Providers -> Email and turn off "Confirm email". Then sign-up returns a session immediately.

To grant admin access, add the user's email to `ADMIN_EMAILS` in the backend `.env` (comma-separated) or set `app_metadata.role = "admin"` for that user in Supabase.

## 5. Run

```bash
cd FOGMODE
npm run dev:api
npm run dev:web
```

The backend evaluates due journeys every 60 seconds, like the local development server. For 24/7 operation, run it under a process manager (pm2, systemd, or a container) or put it behind a reverse proxy.

## 6. Provider key

Set `RAILRADAR_API_KEY` in `services/backend/.env`. The key must have remaining quota. Without it the app starts and shows an honest "provider setup needed" state.

## Notes

- Notifications (SNS) are not configured in this path. Alerts are still stored and shown in the app.
- Scheduled ingestion is handled by the running server process, not by EventBridge.
- Station transfer datasets are optional (`STATION_TRANSFER_FILE`).
