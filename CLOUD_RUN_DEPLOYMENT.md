# SAKHI — Google Cloud Run Deployment & Secret Manager Guide

## 1. Architecture & Same-Origin Serving

SAKHI runs as a single Node.js v22 + Express (`server.ts`) service:

- **Production build**: `npm run build` (`vite build` outputs the React SPA to `dist/`).
- **Production start**: `npm start` (`node server.ts`).
- **Port & host binding**: Listens on `process.env.PORT` (defaults to `3000`) bound to `0.0.0.0`, with `app.set('trust proxy', 1)` enabled for Cloud Run HTTPS forwarding (`X-Forwarded-Proto`).
- **Single-origin routing**: In `NODE_ENV=production`, Express serves `/api/*` routes and static `dist/` assets + SPA fallback from the exact same Cloud Run URL. Frontend code uses relative `/api/*` paths (no separate API base URL or hardcoded localhost URLs needed).

---

## 2. Environment Variables & Secrets Classification

### Server-Only Secrets (Store in Google Cloud Secret Manager — NEVER prefix with `VITE_`)

| Variable | Purpose | Required For |
| --- | --- | --- |
| `GEMINI_API_KEY` | Google Gemini AI SDK (`@google/genai`) | AI Safety Assistant (`/api/assistant/chat`) |
| `GOOGLE_MAPS_API_KEY` | Server-side Places API (New), Geocoding, Routes API | Location search, nearby safety services, route scoring |
| `EXOTEL_API_KEY` | Exotel REST Basic Auth key | Real SMS dispatch & status polling |
| `EXOTEL_API_TOKEN` | Exotel REST Basic Auth token | Real SMS dispatch & status polling |
| `EXOTEL_ACCOUNT_SID` | Exotel account SID (`my.exotel.com`) | Real SMS dispatch & status polling |
| `EXOTEL_SENDER_ID` | Approved 6-character Indian DLT Header / Sender ID | TRAI DLT compliance in India |
| `EXOTEL_DLT_ENTITY_ID` | Registered TRAI DLT Principal Entity ID | TRAI DLT compliance in India |
| `EXOTEL_DLT_TEMPLATE_ID` | Approved Emergency Transactional DLT Template ID | TRAI DLT compliance in India |
| `EXOTEL_CALLBACK_SECRET` | Random high-entropy secret (e.g. `openssl rand -hex 24`) | Authenticating `/api/emergency/provider-callback` (`?token=` or `x-exotel-callback-token`) |

> **Important**: If Exotel credentials are omitted, `/api/emergency/config` safely reports `exotelConfigured: false`, `/api/emergency/trigger` returns `EXOTEL_NOT_CONFIGURED` (non-simulation), and SAKHI preserves the native device `sms:` composer fallback and `tel:` helpline/contact dialler.

### Non-Secret Server Runtime Environment Variables

| Variable | Example / Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables static `dist/` serving and disables dev Vite middleware & loopback gateway overrides |
| `APP_URL` | `https://<your-cloud-run-service>.run.app` | Public HTTPS Cloud Run URL used for Maps referer & default Exotel `StatusCallback` base URL (AI Studio injects automatically; update if deploying standalone) |
| `EXOTEL_API_DOMAIN` | `api.in.exotel.com` | Exotel Mumbai cluster (`api.in.exotel.com`) or Singapore (`api.exotel.com`) |
| `EXOTEL_DLT_MESSAGE_TEMPLATE` | *(optional)* | Custom template string matching approved DLT text using `{name}`, `{reason}`, `{location}`, `{journey}`, `{time}` |
| `EXOTEL_STATUS_CALLBACK_URL` | *(optional)* | Override only if routing webhook callbacks through a custom proxy |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` *(optional)* | Optional Gemini model override |

### Build-Time Browser Key

- `VITE_GOOGLE_MAPS_API_KEY`: Injected by Vite at **build time** (`npm run build`) for browser Maps JS rendering. Restrict this key in Google Cloud Console by **HTTP referrer** (`https://<your-cloud-run-service>.run.app/*`) and enable only Maps JavaScript API / Places API (New) / Routes API. Never place `EXOTEL_*` or `GEMINI_API_KEY` into any `VITE_*` variable.

---

## 3. Google Cloud Secret Manager Setup

Create secrets in your Google Cloud project (`<PROJECT_ID>`):

```bash
# Replace <PROJECT_ID> and pipe each real value securely via stdin
printf '%s' '<YOUR_GEMINI_API_KEY>' | gcloud secrets create sakhi-gemini-api-key --data-file=- --project=<PROJECT_ID>
printf '%s' '<YOUR_GOOGLE_MAPS_API_KEY>' | gcloud secrets create sakhi-maps-api-key --data-file=- --project=<PROJECT_ID>

# Exotel & TRAI DLT secrets (only once Exotel account & DLT approval are active)
printf '%s' '<YOUR_EXOTEL_API_KEY>' | gcloud secrets create sakhi-exotel-api-key --data-file=- --project=<PROJECT_ID>
printf '%s' '<YOUR_EXOTEL_API_TOKEN>' | gcloud secrets create sakhi-exotel-api-token --data-file=- --project=<PROJECT_ID>
printf '%s' '<YOUR_EXOTEL_ACCOUNT_SID>' | gcloud secrets create sakhi-exotel-account-sid --data-file=- --project=<PROJECT_ID>
printf '%s' '<YOUR_DLT_SENDER_ID>' | gcloud secrets create sakhi-exotel-sender-id --data-file=- --project=<PROJECT_ID>
printf '%s' '<YOUR_DLT_ENTITY_ID>' | gcloud secrets create sakhi-exotel-dlt-entity-id --data-file=- --project=<PROJECT_ID>
printf '%s' '<YOUR_DLT_TEMPLATE_ID>' | gcloud secrets create sakhi-exotel-dlt-template-id --data-file=- --project=<PROJECT_ID>
openssl rand -hex 24 | tr -d '\n' | gcloud secrets create sakhi-exotel-callback-secret --data-file=- --project=<PROJECT_ID>
```

Grant your Cloud Run runtime service account `roles/secretmanager.secretAccessor`:

```bash
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:<PROJECT_NUMBER>-compute@developer.gserviceaccount.com" \
  --role="roles/secretmanager.secretAccessor"
```

---

## 4. Deploying / Updating on Cloud Run

```bash
gcloud run deploy <SERVICE_NAME> \
  --project=<PROJECT_ID> \
  --region=<REGION> \
  --source=. \
  --allow-unauthenticated \
  --set-env-vars="NODE_ENV=production,EXOTEL_API_DOMAIN=api.in.exotel.com,APP_URL=https://<YOUR_CLOUD_RUN_URL>" \
  --set-secrets="GEMINI_API_KEY=sakhi-gemini-api-key:latest,GOOGLE_MAPS_API_KEY=sakhi-maps-api-key:latest,EXOTEL_API_KEY=sakhi-exotel-api-key:latest,EXOTEL_API_TOKEN=sakhi-exotel-api-token:latest,EXOTEL_ACCOUNT_SID=sakhi-exotel-account-sid:latest,EXOTEL_SENDER_ID=sakhi-exotel-sender-id:latest,EXOTEL_DLT_ENTITY_ID=sakhi-exotel-dlt-entity-id:latest,EXOTEL_DLT_TEMPLATE_ID=sakhi-exotel-dlt-template-id:latest,EXOTEL_CALLBACK_SECRET=sakhi-exotel-callback-secret:latest"
```

After deployment, verify:
1. `GET https://<YOUR_CLOUD_RUN_URL>/api/health` returns `200 OK` (`{"ok":true,"status":"ok",...}`) with no exposed credentials or PII.
2. `GET https://<YOUR_CLOUD_RUN_URL>/api/emergency/config` returns `exotelConfigured` and `callbackAuthEnforced: true` without secrets.
3. Add the deployed origin to **Firebase Authentication -> Settings -> Authorized domains** and to your **Google Maps browser key HTTP referrer allowlist**.

---

## 5. Cloud Run State & Persistence Notes

- **Authoritative store**: Cloud Firestore (`emergencyAlerts`, `notificationLogs`, `journeyEvents`, `emergencyContacts`, `journeys`) is the authoritative durable store. Local JSON disk persistence is disabled; Cloud Run container memory is used strictly as a short-lived rate-limit and transient webhook cache.
- **Webhook callbacks**: `POST /api/emergency/provider-callback` requires `EXOTEL_CALLBACK_SECRET` and does not hold Firestore Admin credentials, so it cannot modify arbitrary users' Firestore documents. Because Cloud Run can scale across multiple containers, Exotel delivery status is authoritatively reconciled via `GET /api/emergency/:alertId/status?refresh=1` (polling Exotel directly and persisting under the owner's verified Firebase ID token).
