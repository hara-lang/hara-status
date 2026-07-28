# Hara Status

Build health for Hara projects, deployed at `status.hara-lang.org`.

The public dashboard monitors active GitHub Actions workflows in public Hara repositories. GitHub App login is prepared for private repositories the signed-in user can access.

## Setup

1. Create the D1 database and replace `database_id` in `wrangler.jsonc`.
2. Apply `migrations/0001_initial.sql`.
3. Configure Worker secrets: `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_CLIENT_SECRET`, and `SESSION_ENCRYPTION_KEY`.
4. Install GitHub App `4414977` on `hara-lang`, with Actions and metadata read permissions. Configure its webhook as `https://status.hara-lang.org/webhooks/github` and its callback as `https://status.hara-lang.org/auth/github/callback`.
