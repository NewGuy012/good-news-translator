# Development & Self-Hosting

Run **Good News Translator** locally or deploy your own instance on Cloudflare Workers (Free Tier).

> For system diagrams and technical internals, see [architecture.md](./architecture.md).

## Run Locally

Requires [Bun](https://bun.com) `1.5.0` (pinned in `package.json`).

```bash
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:8787`.

### Build, Verify & Audit

```bash
bun run build                  # Bundle client, workers, and Cloudflare Worker
bun run verify                 # Type check, lint, format check, and tests
bun audit                      # Check dependencies for vulnerabilities
```

## Deploy to Cloudflare Workers

Connect this repository to **Cloudflare Workers Builds** (or deploy from the CLI with `bun run deploy`):

- **Build command:** `bun run build`
- **Deploy command:** `bunx wrangler deploy`
- **Optional secret:** `bunx wrangler secret put HOST_PASSCODE` — restricts room creation to booth operators who know that passcode. When unset, hosts can lock a room using any passcode they choose for the session.
