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
bun run build                  # Bundle client, hashed workers, and Cloudflare Worker
bun run verify                 # Type check, lint, format check, and tests
bun audit                      # Check dependencies for vulnerabilities
```

## Optional: Local Server Mode (AV Booth Mac/PC)

By default, Good News Translator runs 100% in the browser. For maximum \$0 sermon accuracy on dedicated AV booth hardware, run any OpenAI-compatible local server with CORS enabled and select **Local Server** in the Host console:

- **Local LLM (`llama.cpp`):** Run `llama-server -m <model.gguf> --port 8080 --jinja` (with CORS enabled for your app origin) on `http://localhost:8080/v1`. Leave the model field blank to auto-use the loaded GGUF model.
- **Local STT (`whisper.cpp`):** Run `whisper-server --port 8081 --cors` on `http://localhost:8081/v1` (or `Speaches` / `mlx-audio`).

If a local server goes offline mid-sermon, the Host console automatically falls back to on-device Browser AI and shows a warning banner with a **Retry** button.

## Deploy to Cloudflare Workers

Connect this repository to **Cloudflare Workers Builds** (or deploy from the CLI with `bun run deploy`):

- **Build command:** `bun run build`
- **Deploy command:** `bunx wrangler deploy`
- **Optional secrets:**
  - `HOST_PASSCODE` — restricts room creation to booth operators who know that passcode. When unset, hosts can lock a room using any passcode they choose for the session.
  - `CLOUD_AI_API_KEY` — enables **Church Cloud Default** in Cloud Backup mode without volunteers pasting keys. **Requires `HOST_PASSCODE` to be set** so paid API keys cannot be exposed publicly.
  - `CLOUD_AI_BASE_URL` — optional custom HTTPS OpenAI-compatible base URL (defaults to `https://api.openai.com/v1`).
  - `CLOUD_AI_STT_MODEL` / `CLOUD_AI_TRANSLATE_MODEL` — optional default model overrides for server Cloud Backup.

Hosts can always enter their own session-only BYOK key (stored in `sessionStorage`, cleared when the tab closes) for OpenAI (`gpt-4o-transcribe` / `gpt-4o-mini`), Groq (`whisper-large-v3` / `llama-3.3-70b-versatile`), Google Gemini (`gemini-2.5-flash` audio STT via `input_audio` + translation), or OpenRouter. On Gemini's free tier, pairing Browser Whisper Turbo (STT override) with Cloud Gemini (Translation) uses half as many requests per sermon.
