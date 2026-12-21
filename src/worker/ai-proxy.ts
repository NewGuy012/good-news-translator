import {
  CLOUD_PROVIDERS,
  MAX_CLOUD_KEY_LENGTH,
  MAX_STT_PROMPT_LENGTH,
  type TranslationContextItem,
  buildSermonTranslationMessages,
  validateCloudBaseUrl,
} from "../shared/ai.ts";
import {
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_TEXT_LENGTH,
  isHexHash,
  isLang,
  normalizeRoomId,
} from "../shared/protocol.ts";
import { readBoundedBody, readBoundedBytes } from "./index.ts";
import type { WorkerEnv } from "./room.ts";

const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const MAX_TRANSLATE_BODY_BYTES = 16_384;
const STT_TIMEOUT_MS = 20_000;
const TRANSLATE_TIMEOUT_MS = 15_000;

function isServerCloudEnabled(env: WorkerEnv): boolean {
  return Boolean(env.HOST_PASSCODE && env.CLOUD_AI_API_KEY);
}

function defaultBaseUrl(env: WorkerEnv): string {
  return env.CLOUD_AI_BASE_URL?.trim() || CLOUD_PROVIDERS.openai.baseUrl;
}

export function handleAiConfig(env: WorkerEnv): Response {
  const validated = validateCloudBaseUrl(
    defaultBaseUrl(env),
    env.CLOUD_AI_BASE_URL,
  );
  return Response.json({
    serverCloudEnabled: isServerCloudEnabled(env),
    defaultBaseUrlOrigin: validated ? new URL(validated).origin : null,
    defaultSttModel:
      env.CLOUD_AI_STT_MODEL?.trim() || CLOUD_PROVIDERS.openai.sttModel,
    defaultTranslateModel:
      env.CLOUD_AI_TRANSLATE_MODEL?.trim() ||
      CLOUD_PROVIDERS.openai.translateModel,
  });
}

async function verifyHostRequest(
  request: Request,
  env: WorkerEnv,
): Promise<{ ok: true; apiKey: string } | { ok: false; response: Response }> {
  const roomId = normalizeRoomId(request.headers.get("x-room-id") ?? "");
  const tokenHash = request.headers.get("x-host-token")?.trim() ?? "";
  if (!roomId || !isHexHash(tokenHash)) {
    return {
      ok: false,
      response: Response.json(
        { error: "Valid host authentication headers are required." },
        { status: 403 },
      ),
    };
  }

  const stub = env.ROOM.get(env.ROOM.idFromName(roomId));
  const verifyRes = await stub.fetch("https://room.internal/verify-host", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-room-id": roomId,
    },
    body: JSON.stringify({ tokenHash }),
  });
  if (!verifyRes.ok) {
    return {
      ok: false,
      response: Response.json(
        { error: "Invalid or expired host credentials." },
        { status: 403 },
      ),
    };
  }

  const byok = request.headers.get("x-cloud-api-key")?.trim() ?? "";
  if (byok.length > MAX_CLOUD_KEY_LENGTH) {
    return {
      ok: false,
      response: Response.json({ error: "API key too long." }, { status: 400 }),
    };
  }
  if (byok) {
    return { ok: true, apiKey: byok };
  }
  if (isServerCloudEnabled(env) && env.CLOUD_AI_API_KEY) {
    return { ok: true, apiKey: env.CLOUD_AI_API_KEY };
  }
  return {
    ok: false,
    response: Response.json(
      {
        error:
          "Provide a Cloud API key or configure HOST_PASSCODE and CLOUD_AI_API_KEY on the Worker.",
      },
      { status: 403 },
    ),
  };
}

function resolveUpstreamBaseUrl(
  provider: string,
  requestedBaseUrl: string,
  env: WorkerEnv,
): string | null {
  if (requestedBaseUrl.trim()) {
    return validateCloudBaseUrl(requestedBaseUrl, env.CLOUD_AI_BASE_URL);
  }
  if (provider === "server") {
    return validateCloudBaseUrl(defaultBaseUrl(env), env.CLOUD_AI_BASE_URL);
  }
  if (Object.hasOwn(CLOUD_PROVIDERS, provider)) {
    const preset = CLOUD_PROVIDERS[provider as keyof typeof CLOUD_PROVIDERS];
    return validateCloudBaseUrl(preset.baseUrl, env.CLOUD_AI_BASE_URL);
  }
  return null;
}

function resolveDefaultModel(
  provider: string,
  kind: "stt" | "translate",
  env: WorkerEnv,
): string {
  if (provider === "server") {
    return kind === "stt"
      ? env.CLOUD_AI_STT_MODEL?.trim() || CLOUD_PROVIDERS.openai.sttModel
      : env.CLOUD_AI_TRANSLATE_MODEL?.trim() ||
          CLOUD_PROVIDERS.openai.translateModel;
  }
  if (Object.hasOwn(CLOUD_PROVIDERS, provider)) {
    const preset = CLOUD_PROVIDERS[provider as keyof typeof CLOUD_PROVIDERS];
    return kind === "stt" ? preset.sttModel : preset.translateModel;
  }
  return "";
}

async function readUpstreamError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as {
      error?: { message?: string } | string;
    };
    if (typeof data.error === "string") return data.error.slice(0, 200);
    if (typeof data.error?.message === "string") {
      return data.error.message.slice(0, 200);
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return `Cloud provider error (HTTP ${res.status}).`;
}

export async function handleAiTranscribe(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const auth = await verifyHostRequest(request, env);
  if (!auth.ok) return auth.response;

  const bytes = await readBoundedBytes(request, MAX_AUDIO_BYTES);
  if (bytes === null) {
    return Response.json(
      { error: "Audio payload exceeds 4 MB limit." },
      { status: 413 },
    );
  }

  let form: Awaited<ReturnType<Response["formData"]>>;
  try {
    const contentType = request.headers.get("content-type") ?? "";
    form = await new Response(bytes, {
      headers: { "content-type": contentType },
    }).formData();
  } catch {
    return Response.json({ error: "Invalid multipart body." }, { status: 400 });
  }

  const file = form.get("file");
  if (!file || typeof file === "string" || file.size === 0) {
    return Response.json({ error: "Audio file is required." }, { status: 400 });
  }

  const provider =
    typeof form.get("provider") === "string"
      ? String(form.get("provider")).trim()
      : "server";
  const requestedBaseUrl =
    typeof form.get("baseUrl") === "string"
      ? String(form.get("baseUrl")).trim()
      : "";
  const baseUrl = resolveUpstreamBaseUrl(provider, requestedBaseUrl, env);
  if (!baseUrl) {
    return Response.json(
      { error: "Disallowed or invalid cloud provider URL." },
      { status: 400 },
    );
  }

  const requestedModel =
    typeof form.get("model") === "string"
      ? String(form.get("model")).trim()
      : "";
  const model = requestedModel || resolveDefaultModel(provider, "stt", env);
  if (!model || model.length > 128) {
    return Response.json(
      { error: "Speech-to-text model is required." },
      { status: 400 },
    );
  }

  const upstreamForm = new FormData();
  const filename = "name" in file && file.name ? file.name : "audio.wav";
  upstreamForm.set("file", file, filename);
  upstreamForm.set("model", model);
  upstreamForm.set("response_format", "json");

  const language =
    typeof form.get("language") === "string"
      ? String(form.get("language")).trim()
      : "";
  if (isLang(language)) {
    upstreamForm.set("language", language);
  }
  const prompt =
    typeof form.get("prompt") === "string"
      ? String(form.get("prompt")).trim().slice(0, MAX_STT_PROMPT_LENGTH)
      : "";
  if (prompt) {
    upstreamForm.set("prompt", prompt);
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${auth.apiKey}` },
      body: upstreamForm,
      signal: AbortSignal.timeout(STT_TIMEOUT_MS),
    });
  } catch {
    return Response.json(
      { error: "Cloud speech-to-text request failed or timed out." },
      { status: 502 },
    );
  }

  if (!upstreamRes.ok) {
    return Response.json(
      { error: await readUpstreamError(upstreamRes) },
      { status: upstreamRes.status === 401 ? 401 : 502 },
    );
  }
  try {
    const data = (await upstreamRes.json()) as { text?: unknown };
    const text = typeof data.text === "string" ? data.text.trim() : "";
    return Response.json({ text });
  } catch {
    return Response.json(
      { error: "Invalid response from cloud STT provider." },
      { status: 502 },
    );
  }
}

export async function handleAiTranslate(
  request: Request,
  env: WorkerEnv,
): Promise<Response> {
  const auth = await verifyHostRequest(request, env);
  if (!auth.ok) return auth.response;

  const rawBody = await readBoundedBody(request, MAX_TRANSLATE_BODY_BYTES);
  if (rawBody === null) {
    return Response.json({ error: "Request body too large." }, { status: 413 });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (typeof parsed !== "object" || parsed === null) {
    return Response.json(
      { error: "Invalid request payload." },
      { status: 400 },
    );
  }

  const body = parsed as Record<string, unknown>;
  if (!isLang(body.srcLang) || !isLang(body.tgtLang)) {
    return Response.json({ error: "Unsupported language." }, { status: 400 });
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > MAX_TEXT_LENGTH) {
    return Response.json(
      { error: `Text is required (max ${MAX_TEXT_LENGTH} characters).` },
      { status: 400 },
    );
  }

  const provider =
    typeof body.provider === "string" ? body.provider.trim() : "server";
  const requestedBaseUrl =
    typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
  const baseUrl = resolveUpstreamBaseUrl(provider, requestedBaseUrl, env);
  if (!baseUrl) {
    return Response.json(
      { error: "Disallowed or invalid cloud provider URL." },
      { status: 400 },
    );
  }

  const requestedModel =
    typeof body.model === "string" ? body.model.trim() : "";
  const model =
    requestedModel || resolveDefaultModel(provider, "translate", env);
  if (!model || model.length > 128) {
    return Response.json(
      { error: "Translation model is required." },
      { status: 400 },
    );
  }

  const context: TranslationContextItem[] = [];
  if (Array.isArray(body.context)) {
    for (const item of body.context.slice(-MAX_CONTEXT_SEGMENTS)) {
      if (typeof item !== "object" || item === null) continue;
      const entry = item as Record<string, unknown>;
      const sourceText =
        typeof entry.sourceText === "string"
          ? entry.sourceText.trim().slice(0, MAX_TEXT_LENGTH)
          : "";
      const translatedText =
        typeof entry.translatedText === "string"
          ? entry.translatedText.trim().slice(0, MAX_TEXT_LENGTH)
          : "";
      if (sourceText && translatedText) {
        context.push({ sourceText, translatedText });
      }
    }
  }
  const glossary =
    typeof body.glossary === "string"
      ? body.glossary.trim().slice(0, MAX_GLOSSARY_LENGTH)
      : undefined;

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${auth.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: buildSermonTranslationMessages({
          text,
          srcLang: body.srcLang,
          tgtLang: body.tgtLang,
          context,
          glossary,
        }),
        temperature: 0.1,
        max_tokens: 512,
      }),
      signal: AbortSignal.timeout(TRANSLATE_TIMEOUT_MS),
    });
  } catch {
    return Response.json(
      { error: "Cloud translation request failed or timed out." },
      { status: 502 },
    );
  }

  if (!upstreamRes.ok) {
    return Response.json(
      { error: await readUpstreamError(upstreamRes) },
      { status: upstreamRes.status === 401 ? 401 : 502 },
    );
  }
  try {
    const data = (await upstreamRes.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const content = data.choices?.[0]?.message?.content;
    const translated = typeof content === "string" ? content.trim() : "";
    return Response.json({ text: translated });
  } catch {
    return Response.json(
      { error: "Invalid response from cloud translation provider." },
      { status: 502 },
    );
  }
}
