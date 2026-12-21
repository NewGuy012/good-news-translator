import type { Direction, Lang } from "../../shared/protocol.ts";
import type {
  AiRequest,
  AiResponse,
  NeuralVoiceId,
  WhisperModelId,
} from "../workers/ai.worker.ts";

type AiProgressEvent = Extract<AiResponse, { type: "progress" }>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

class AiWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private listeners = new Set<(event: AiProgressEvent) => void>();

  onProgress(listener: (event: AiProgressEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker("/ai-worker.js", { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<AiResponse>) => {
      const msg = event.data;
      if (!("id" in msg)) {
        for (const listener of this.listeners) listener(msg);
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        entry.reject(new Error(msg.error));
      }
    });
    const failAll = (message: string) => {
      for (const entry of this.pending.values()) {
        entry.reject(new Error(message));
      }
      this.pending.clear();
    };
    worker.addEventListener("error", (event) => {
      failAll(event.message || "AI worker crashed.");
      worker.terminate();
      if (this.worker === worker) this.worker = null;
    });
    worker.addEventListener("messageerror", () => {
      failAll("AI worker sent an unreadable message.");
    });
    this.worker = worker;
    return worker;
  }

  private call<T>(
    payload: DistributiveOmit<AiRequest, "id">,
    transfer: Transferable[] = [],
  ): Promise<T> {
    const id = this.nextId++;
    const worker = this.getWorker();
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      worker.postMessage({ ...payload, id } as AiRequest, transfer);
    });
  }

  loadStt(modelId: WhisperModelId): Promise<{ ready: boolean }> {
    return this.call({ type: "load-stt", modelId });
  }

  transcribe(
    modelId: WhisperModelId,
    audio: Float32Array,
    direction: Direction,
  ): Promise<{ text: string }> {
    const copy = audio.slice();
    return this.call({ type: "transcribe", modelId, audio: copy, direction }, [
      copy.buffer,
    ]);
  }

  loadTranslator(): Promise<{ ready: boolean }> {
    return this.call({ type: "load-translator" });
  }

  translate(
    text: string,
    srcLang: Lang,
    tgtLang: Lang,
  ): Promise<{ text: string }> {
    return this.call({ type: "translate", text, srcLang, tgtLang });
  }

  loadTts(): Promise<{ ready: boolean }> {
    return this.call({ type: "load-tts" });
  }

  speak(
    text: string,
    lang: Lang,
    voice: NeuralVoiceId,
    speed: number,
  ): Promise<{ audio: Float32Array; sampleRate: number }> {
    return this.call({ type: "speak", text, lang, voice, speed });
  }
}

export const aiClient = new AiWorkerClient();
