# Development & Self-Hosting

Run **Good News Translator** locally or deploy your own free-tier instance on Cloudflare Workers.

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

## Optional: Apple Silicon Local Server Recipes (Maximum Accuracy)

By default, Good News Translator runs 100% in the AV booth browser via WebGPU (**Balanced** or **High Accuracy** presets + **Supertonic 3** neural TTS). For maximum accuracy on an Apple Silicon Mac (M-series Pro/Max/Studio with 24–64+ GB unified memory), run any OpenAI-compatible local server with CORS enabled and switch **AI Mode** to **Local Server** in `/host`:

### 1. Local STT — `whisper.cpp` (`:8081/v1`)

```bash
brew install whisper-cpp
# Download ggml-large-v3.bin (or ggml-large-v3-turbo.bin) first:
whisper-server \
  -m ~/models/ggml-large-v3.bin \
  -l ko \
  --port 8081 \
  --host 127.0.0.1 \
  --cors
```

### 2. Local LLM Translation — `llama.cpp` (`:8080/v1`)

```bash
brew install llama.cpp
# Great Korean <-> English sermon models on 24-64 GB Apple Silicon:
# - Qwen3-8B / Qwen3-14B / Qwen3-30B-A3B (thinking disabled automatically)
# - HY-MT1.5-7B (dedicated translation model)
# - EXAONE-3.5-7.8B-Instruct (strong Korean pastoral tone)
llama-server \
  -m ~/models/Qwen3-14B-Q4_K_M.gguf \
  --port 8080 \
  --host 127.0.0.1 \
  --jinja \
  --ctx-size 8192 \
  -ngl 99
```

> Leave **Local LLM model** blank in `/host` to auto-use whichever model `llama-server` has loaded. If you access the app from a hosted HTTPS origin, ensure your local server allows CORS for that origin (Chrome allows `http://localhost` from HTTPS pages as a secure loopback exception).

### 3. Optional Local TTS — OpenAI `/v1/audio/speech` (`:8082/v1`)

Leave **Local TTS URL** blank to keep using **Browser Supertonic 3** (recommended — zero extra setup, default **M3** male voice). To run a native MLX/Python TTS server instead (e.g., `mlx-audio` with `Qwen3-TTS` or `Supertonic 3`), expose an OpenAI-compatible `POST http://127.0.0.1:8082/v1/audio/speech` endpoint returning `audio/mpeg` (MP3) with CORS enabled and fill in the **Local TTS URL** field.

If any local endpoint goes offline mid-sermon, the Host console automatically falls back to Browser WebGPU / Supertonic 3 and displays a warning banner with a **Retry** button.

## Deploy to Cloudflare Workers

Connect this repository to **Cloudflare Workers Builds** (or deploy from the CLI with `bun run deploy`):

- **Build command:** `bun run build`
- **Deploy command:** `bunx wrangler deploy`
- **Optional secret:**
  - `HOST_PASSCODE` — restricts room creation to booth operators who know that passcode. When unset, hosts can lock a room using any passcode they choose for the session.

No Cloud AI secrets are used or required.
