<div align="center">

<img src="./public/icon.svg" alt="Good News Translator icon" width="108" height="108" />

# Good News Translator

**Live sermon translation, powered by on-device AI.**

**Live app:** [https://good-news-translator.juyoung-m-yoo.workers.dev/](https://good-news-translator.juyoung-m-yoo.workers.dev/)

[![Live App](https://img.shields.io/badge/Live-workers.dev-16A34A)](https://good-news-translator.juyoung-m-yoo.workers.dev/)
[![Bun 1.5](https://img.shields.io/badge/Bun-1.5.0-fbf0df?logo=bun&logoColor=000000)](https://bun.com)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-Free_Tier-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=000000)](https://react.dev)
[![Architecture](https://img.shields.io/badge/Docs-Architecture-0B162C)](./docs/architecture.md)

</div>

---

Broadcast live sermon translations to congregants' phones with **no per-minute fees** and **no paid AI accounts** to set up. It currently translates between Korean and English, and is built so more languages can be added easily. Speech recognition and translation run directly in your web browser, so only the live text is sent to listeners' phones.

See **[docs/architecture.md](./docs/architecture.md)** for system diagrams and technical details.

## Quick Start

**Use the live app:** Open [good-news-translator.juyoung-m-yoo.workers.dev](https://good-news-translator.juyoung-m-yoo.workers.dev/), click **Host** in the header to start a room (e.g., `sunday`), and share `/r/sunday` or its printable QR code with your congregation.

> **Tip:** Click **Preload Offline Models** in the Host console before service so models are cached locally in the browser.

**Run locally (Bun 1.5):**

```bash
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:8787`.

```bash
bun run build                  # Bundle client, workers, and Cloudflare Worker
bun run verify                 # Type check, lint, format check, and tests
bun audit                      # Check dependencies for vulnerabilities
```

## Deploy

Connect this repo to **Cloudflare Workers Builds** (Bun `1.5.0` is pinned in `package.json`):

- **Build command:** `bun run build`
- **Deploy command:** `bunx wrangler deploy`
- **Optional secret:** `bunx wrangler secret put HOST_PASSCODE` (restricts room creation to operators with that passcode)

## Licensing & Attributions

© 2026 **Good News Translator**. All rights reserved for original project code unless a `LICENSE` file is added. Third-party models and packages use their own licenses:

| Model                                                                                                                                       | Creator / Port               | License                                |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------- |
| [`whisper-base`](https://huggingface.co/onnx-community/whisper-base) / [`whisper-tiny`](https://huggingface.co/onnx-community/whisper-tiny) | OpenAI / `onnx-community`    | Apache-2.0 (original repo: MIT)        |
| [`nllb-200-distilled-600M`](https://huggingface.co/Xenova/nllb-200-distilled-600M)                                                          | Meta AI / `Xenova`           | **CC-BY-NC-4.0** (non-commercial only) |
| [`Supertonic-TTS-2-ONNX`](https://huggingface.co/onnx-community/Supertonic-TTS-2-ONNX)                                                      | Supertone / `onnx-community` | **OpenRAIL-M**                         |

> Built-in browser APIs (`speechSynthesis`, Web Speech, Chrome `Translator`) follow browser/OS terms. Because `nllb-200-distilled-600M` is **CC-BY-NC-4.0**, the NLLB-200 fallback may only be used for non-commercial purposes (churches, research, personal use).

| Software                                                                                                                                               | License           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| [`react`](https://react.dev), `react-dom`, [`onnxruntime-web`](https://onnxruntime.ai), [`uqr`](https://github.com/unjs/uqr), [`bun`](https://bun.com) | MIT               |
| [`@huggingface/transformers`](https://huggingface.co/docs/transformers.js)                                                                             | Apache-2.0        |
| [`wrangler`](https://developers.cloudflare.com/workers/wrangler/)                                                                                      | MIT OR Apache-2.0 |
