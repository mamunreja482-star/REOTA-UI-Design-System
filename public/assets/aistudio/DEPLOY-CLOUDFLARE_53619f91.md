# Deploy

Cloudflare Pages hosts only the website (frontend). The Node backend (login, security, Firebase data) must run on a Node host such as Google Cloud Run; Pages forwards `/api/*` to it.

1. Backend: `gcloud run deploy mun-erp-api --source . --region asia-south1 --allow-unauthenticated`
   Set env vars/secrets from `.env.example` (DATA_ENCRYPTION_KEY, ADMIN_DEFAULT_PASSWORD, BACKUP_MASTER_KEY, Firebase service account...) and `AUTH_DISABLED=false`.
2. Frontend: `npm ci && npm run build`, then `npx wrangler pages deploy dist --project-name mun-erp`
3. Cloudflare Pages -> Settings -> Environment variables: `BACKEND_URL` = your Cloud Run URL.
4. Add your domain in Pages -> Custom domains; add it to `ALLOWED_ORIGINS` on the backend.
