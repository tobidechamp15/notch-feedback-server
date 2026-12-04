# Notch feedback server

Collects the ratings and notes people send from the Notch app. Node 18+, no dependencies.

- `POST /api/feedback`: used by the app
- `GET /?token=ADMIN_TOKEN`: responses page with the average rating and a CSV download
- `GET /api/feedback?token=ADMIN_TOKEN`: all responses as JSON
- `GET /health`

## Hosting on Render with Supabase

1. In Supabase, create a project. Open **SQL Editor** → **New query**, paste in `supabase.sql` and click **Run**.
2. In Supabase, open **Project Settings** → **API**. Copy the **Project URL** and a **secret key** (`sb_secret_…`, under API Keys) or the legacy **service_role** key.
   Keep the key secret; it never goes into the app.
3. In Render, choose **New** → **Blueprint**, pick this repository, then paste in `SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY` when Render asks for them.
4. Once it's live, find `ADMIN_TOKEN` in the service's **Environment** tab and open
   `https://<your-service>.onrender.com/?token=<ADMIN_TOKEN>`.

On the free plan the server sleeps after 15 minutes idle. The first response after that takes up to a minute;
the app waits and retries, so nothing is lost.

## Running locally

```bash
ADMIN_TOKEN=pick-a-secret npm start   # saves to data/feedback.jsonl when Supabase isn't set
```
