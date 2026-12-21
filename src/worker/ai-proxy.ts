import {
  CLOUD_PROVIDERS,
  MAX_CLOUD_KEY_LENGTH,
  MAX_STT_PROMPT_LENGTH,
  type TranslationContextItem,
  buildSermonTranslationMessages,
  stripThinkingTags,
  validateCloudBaseUrl,
} from "../shared/ai.ts";
import {
  MAX_CONTEXT_SEGMENTS,
  MAX_GLOSSARY_LENGTH,
  MAX_TEXT_LENGTH,
  SUPPORTED_LANGUAGES,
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
const GEMINI_HOST = "generativelanguage.googleapis.com";

function isGeminiHost(baseUrl: string): boolean {
  try {
    return new URL(baseUrl).host === GEMINI_HOST;
  } catch {
    return false;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function extractChatContent(data: unknown): string {
  const first =
    typeof data === "object" &&
    data !== null &&
    "choices" in data &&
    Array.isArray(data.choices)
      ? (data.choices[0] as unknown)
      : null;
  const message =
    typeof first === "object" && first !== null && "message" in first
      ? first.message
      : null;
  const content =
    typeof message === "object" &&
    message !== null &&
    "content" in message &&
    typeof message.content === "string"
      ? message.content
      : "";
  return stripThinkingTags(content);
}

function isServerCloudEnabled(env: WorkerEnv): boolean {
  return Boolean(env.HOST_PASSCODE && env.CLOUD_AI_API_KEY);
}

function defaultBaseUrl(env: WorkerEnv): string {
  return env.CLOUD_AI_BASE_URL?.trim() || CLOUD_PROVIDERS.openai.baseUrl;
}

export function handleAiConfig(env: WorkerEnv): Response {
  return Response.json({
    serverCloudEnabled: isServerCloudEnabled(env),
    defaultSttModel:
      env.CLOUD_AI_STT_MODEL?.trim() || CLOUD_PROVIDERS.openai.sttModel,
    defaultTranslateModel:
      env.CLOUD_AI_TRANSLATE_MODEL?.trim() ||
      CLOUD_PROVIDERS.openai.translateModel,
  });
}

function readFormField(
  form: { get(name: string): unknown },
  key: string,
): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

async function verifyHostRequest(
  request: Request,
  env: WorkerEnv,
): Promise<{ ok: true; byok: string } | { ok: false; response: Response }> {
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
  return { ok: true, byok };
}

function resolveCloudAuthAndUrl(params: {
  provider: string;
  requestedBaseUrl: string;
  byok: string;
  env: WorkerEnv;
}):
  | { ok: true; apiKey: string; baseUrl: string }
  | { ok: false; response: Response } {
  if (params.byok) {
    const baseUrl = resolveUpstreamBaseUrl(
      params.provider,
      params.requestedBaseUrl,
      params.env,
    );
    if (!baseUrl) {
      return {
        ok: false,
        response: Response.json(
          { error: "Disallowed or invalid cloud provider URL." },
          { status: 400 },
        ),
      };
    }
    return { ok: true, apiKey: params.byok, baseUrl };
  }

  if (!isServerCloudEnabled(params.env) || !params.env.CLOUD_AI_API_KEY) {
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
  if (params.provider !== "server") {
    return {
      ok: false,
      response: Response.json(
        {
          error:
            "Provide a Cloud API key for this provider, or select Church Cloud Default.",
        },
        { status: 403 },
      ),
    };
  }
  const serverBaseUrl = validateCloudBaseUrl(
    defaultBaseUrl(params.env),
    params.env.CLOUD_AI_BASE_URL,
  );
  if (
    !serverBaseUrl ||
    (params.requestedBaseUrl &&
      validateCloudBaseUrl(
        params.requestedBaseUrl,
        params.env.CLOUD_AI_BASE_URL,
      ) !== serverBaseUrl)
  ) {
    return {
      ok: false,
      response: Response.json(
        { error: "Disallowed or invalid cloud provider URL." },
        { status: 400 },
      ),
    };
  }
  return {
    ok: true,
    apiKey: params.env.CLOUD_AI_API_KEY,
    baseUrl: serverBaseUrl,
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
    const data: unknown = await res.json();
    if (typeof data === "object" && data !== null && "error" in data) {
      const { error } = data;
      if (typeof error === "string") return error.slice(0, 200);
      if (
        typeof error === "object" &&
        error !== null &&
        "message" in error &&
        typeof error.message === "string"
      ) {
        return error.message.slice(0, 200);
      }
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

  const provider = readFormField(form, "provider") || "server";
  const requestedBaseUrl = readFormField(form, "baseUrl");
  const cloud = resolveCloudAuthAndUrl({
    provider,
    requestedBaseUrl,
    byok: auth.byok,
    env,
  });
  if (!cloud.ok) return cloud.response;

  const requestedModel = readFormField(form, "model");
  const model = requestedModel || resolveDefaultModel(provider, "stt", env);
  if (!model || model.length > 128) {
    return Response.json(
      { error: "Speech-to-text model is required." },
      { status: 400 },
    );
  }

  const language = readFormField(form, "language");
  const prompt = readFormField(form, "prompt").slice(0, MAX_STT_PROMPT_LENGTH);
  const filename = "name" in file && file.name ? file.name : "audio.wav";

  if (isGeminiHost(cloud.baseUrl)) {
    const audioBytes = new Uint8Array(await file.arrayBuffer());
    const audioBase64 = bytesToBase64(audioBytes);
    const audioFormat =
      file.type === "audio/mpeg" || filename.toLowerCase().endsWith(".mp3")
        ? "mp3"
        : "wav";
    const langName = isLang(language)
      ? SUPPORTED_LANGUAGES[language].name
      : "the spoken language";
    const instruction = [
      `Transcribe the spoken sermon audio verbatim in ${langName}.`,
      prompt
        ? `Vocabulary and recent context hints (do not copy if not spoken): ${prompt}`
        : "",
      "Output ONLY the transcript text with no labels, commentary, or quotation marks. Output an empty string if there is no speech.",
    ]
      .filter(Boolean)
      .join("\n");

    let geminiRes: Response;
    try {
      geminiRes = await fetch(`${cloud.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cloud.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          reasoning_effort: "none",
          temperature: 0,
          max_tokens: 512,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: instruction },
                {
                  type: "input_audio",
                  input_audio: { data: audioBase64, format: audioFormat },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(STT_TIMEOUT_MS),
      });
    } catch {
      return Response.json(
        { error: "Cloud speech-to-text request failed or timed out." },
        { status: 502 },
      );
    }
    if (!geminiRes.ok) {
      return Response.json(
        { error: await readUpstreamError(geminiRes) },
        { status: geminiRes.status === 401 ? 401 : 502 },
      );
    }
    try {
      const data: unknown = await geminiRes.json();
      return Response.json({ text: extractChatContent(data) });
    } catch {
      return Response.json(
        { error: "Invalid response from cloud STT provider." },
        { status: 502 },
      );
    }
  }

  const upstreamForm = new FormData();
  upstreamForm.set("file", file, filename);
  upstreamForm.set("model", model);
  upstreamForm.set("response_format", "json");
  if (isLang(language)) {
    upstreamForm.set("language", language);
  }
  if (prompt) {
    upstreamForm.set("prompt", prompt);
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(`${cloud.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cloud.apiKey}` },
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
    const data: unknown = await upstreamRes.json();
    const text =
      typeof data === "object" &&
      data !== null &&
      "text" in data &&
      typeof data.text === "string"
        ? data.text.trim()
        : "";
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
  if (body.srcLang === body.tgtLang) {
    return Response.json({ text });
  }

  const provider =
    typeof body.provider === "string" ? body.provider.trim() : "server";
  const requestedBaseUrl =
    typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
  const cloud = resolveCloudAuthAndUrl({
    provider,
    requestedBaseUrl,
    byok: auth.byok,
    env,
  });
  if (!cloud.ok) return cloud.response;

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
    upstreamRes = await fetch(`${cloud.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cloud.apiKey}`,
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
        ...(isGeminiHost(cloud.baseUrl) ? { reasoning_effort: "none" } : {}),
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
    const data: unknown = await upstreamRes.json();
    return Response.json({ text: extractChatContent(data) });
  } catch {
    return Response.json(
      { error: "Invalid response from cloud translation provider." },
      { status: 502 },
    );
  }
}
