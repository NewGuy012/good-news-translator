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

interface QueuedJob {
  id: number;
  payload: DistributiveOmit<AiRequest, "id">;
  transfer: Transferable[];
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

class AiWorkerClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private highQueue: QueuedJob[] = [];
  private lowJob: QueuedJob | null = null;
  private activeId: number | null = null;
  private listeners = new Set<(event: AiProgressEvent) => void>();

  onProgress(listener: (event: AiProgressEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(__AI_WORKER_URL__, { type: "module" });
    worker.addEventListener("message", (event: MessageEvent<AiResponse>) => {
      const msg = event.data;
      if (!("id" in msg)) {
        for (const listener of this.listeners) listener(msg);
        return;
      }
      const entry = this.pending.get(msg.id);
      if (entry) {
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.data);
        } else {
          entry.reject(new Error(msg.error));
        }
      }
      if (this.activeId === msg.id) {
        this.activeId = null;
        this.pump();
      }
    });
    const failAll = (message: string) => {
      for (const entry of this.pending.values()) {
        entry.reject(new Error(message));
      }
      this.pending.clear();
      for (const job of this.highQueue) {
        job.reject(new Error(message));
      }
      this.highQueue = [];
      if (this.lowJob) {
        this.lowJob.resolve({ text: "" });
        this.lowJob = null;
      }
      this.activeId = null;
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

  private pump(): void {
    if (this.activeId !== null) return;
    const job = this.highQueue.shift() ?? this.lowJob;
    if (!job) return;
    if (job === this.lowJob) this.lowJob = null;

    this.activeId = job.id;
    const worker = this.getWorker();
    this.pending.set(job.id, { resolve: job.resolve, reject: job.reject });
    try {
      worker.postMessage(
        { ...job.payload, id: job.id } as AiRequest,
        job.transfer,
      );
    } catch (error) {
      this.pending.delete(job.id);
      this.activeId = null;
      job.reject(error instanceof Error ? error : new Error(String(error)));
      this.pump();
    }
  }

  private enqueue<T>(
    payload: DistributiveOmit<AiRequest, "id">,
    priority: "high" | "low",
    transfer: Transferable[] = [],
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const job: QueuedJob = {
        id,
        payload,
        transfer,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      if (priority === "high") {
        // Drop any stale queued interim preview whenever a final/load job arrives.
        if (this.lowJob) {
          this.lowJob.resolve({ text: "" });
          this.lowJob = null;
        }
        this.highQueue.push(job);
      } else {
        if (this.lowJob) {
          this.lowJob.resolve({ text: "" });
        }
        this.lowJob = job;
      }
      this.pump();
    });
  }

  getCapabilities(): Promise<{ webgpu: boolean }> {
    return this.enqueue({ type: "capabilities" }, "high");
  }

  loadStt(modelId: WhisperModelId): Promise<{ ready: boolean }> {
    return this.enqueue({ type: "load-stt", modelId }, "high");
  }

  transcribe(
    modelId: WhisperModelId,
    audio: Float32Array,
    direction: Direction,
  ): Promise<{ text: string }> {
    const copy = audio.slice();
    return this.enqueue(
      { type: "transcribe", modelId, audio: copy, direction },
      "high",
      [copy.buffer],
    );
  }

  transcribeInterim(
    modelId: WhisperModelId,
    audio: Float32Array,
    direction: Direction,
  ): Promise<{ text: string }> {
    const copy = audio.slice();
    return this.enqueue(
      { type: "transcribe", modelId, audio: copy, direction },
      "low",
      [copy.buffer],
    );
  }

  loadTranslator(): Promise<{ ready: boolean }> {
    return this.enqueue({ type: "load-translator" }, "high");
  }

  translate(
    text: string,
    srcLang: Lang,
    tgtLang: Lang,
  ): Promise<{ text: string }> {
    return this.enqueue({ type: "translate", text, srcLang, tgtLang }, "high");
  }

  loadTts(): Promise<{ ready: boolean }> {
    return this.enqueue({ type: "load-tts" }, "high");
  }

  speak(
    text: string,
    lang: Lang,
    voice: NeuralVoiceId,
    speed: number,
  ): Promise<{ audio: Float32Array; sampleRate: number }> {
    return this.enqueue({ type: "speak", text, lang, voice, speed }, "high");
  }
}

export const aiClient = new AiWorkerClient();
