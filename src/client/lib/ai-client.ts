import type { TranslationContextItem } from "../../shared/ai.ts";
import type { Direction, Lang } from "../../shared/protocol.ts";
import type {
  SttRequest,
  SttResponse,
  WhisperModelId,
} from "../workers/stt.worker.ts";
import type {
  TranslateRequest,
  TranslateResponse,
} from "../workers/translate.worker.ts";
import type {
  WebGpuCapabilities,
  WorkerProgressMessage,
} from "../workers/worker-utils.ts";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

interface QueuedJob<Req> {
  id: number;
  payload: DistributiveOmit<Req, "id">;
  transfer: Transferable[];
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

export class WorkerRpcClient<
  Req extends { id: number },
  Res extends
    | WorkerProgressMessage
    | { id: number; ok: true; data: unknown }
    | { id: number; ok: false; error: string },
> {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private highQueue: Array<QueuedJob<Req>> = [];
  private lowJob: QueuedJob<Req> | null = null;
  private activeId: number | null = null;
  private terminatePending = false;
  private listeners = new Set<(event: WorkerProgressMessage) => void>();
  private crashListeners = new Set<() => void>();
  private readonly createWorker: () => Worker;
  private readonly label: string;
  private readonly onCrashCallback?: () => void;

  constructor(createWorker: () => Worker, label: string, onCrash?: () => void) {
    this.createWorker = createWorker;
    this.label = label;
    this.onCrashCallback = onCrash;
  }

  onProgress(listener: (event: WorkerProgressMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onCrash(listener: () => void): () => void {
    this.crashListeners.add(listener);
    return () => this.crashListeners.delete(listener);
  }

  notify(payload: unknown): void {
    if (!this.worker) return;
    try {
      this.worker.postMessage(payload);
    } catch {
      // Ignore postMessage errors on a terminating worker.
    }
  }

  private failAll(message: string): void {
    const pendingEntries = Array.from(this.pending.values());
    const queuedJobs = this.highQueue;
    const droppedLow = this.lowJob;
    this.pending.clear();
    this.highQueue = [];
    this.lowJob = null;
    this.activeId = null;
    this.terminatePending = false;
    for (const entry of pendingEntries) {
      entry.reject(new Error(message));
    }
    for (const job of queuedJobs) {
      job.reject(new Error(message));
    }
    if (droppedLow) {
      droppedLow.resolve({ text: "" });
    }
  }

  terminateWhenIdle(): void {
    if (this.lowJob) {
      this.lowJob.resolve({ text: "" });
      this.lowJob = null;
    }
    if (!this.worker) return;
    if (this.activeId === null && this.highQueue.length === 0) {
      this.terminatePending = false;
      const worker = this.worker;
      this.worker = null;
      worker.terminate();
      return;
    }
    this.terminatePending = true;
  }

  terminateNow(reason = `${this.label} worker terminated.`): void {
    const worker = this.worker;
    this.worker = null;
    worker?.terminate();
    this.failAll(reason);
  }

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    worker.addEventListener("message", (event: MessageEvent<Res>) => {
      if (this.worker !== worker) return;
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
    worker.addEventListener("error", (event) => {
      this.crashWorker(
        worker,
        event.message || `${this.label} worker crashed.`,
      );
    });
    worker.addEventListener("messageerror", () => {
      this.crashWorker(
        worker,
        `${this.label} worker sent an unreadable message.`,
      );
    });
    this.worker = worker;
    return worker;
  }

  private crashWorker(worker: Worker, message: string): void {
    worker.terminate();
    if (this.worker !== worker) return;
    this.worker = null;
    this.onCrashCallback?.();
    for (const listener of this.crashListeners) listener();
    this.failAll(message);
  }

  private pump(): void {
    if (this.activeId !== null) return;
    if (this.terminatePending && this.highQueue.length === 0) {
      this.terminatePending = false;
      const worker = this.worker;
      this.worker = null;
      worker?.terminate();
      return;
    }
    const job = this.highQueue.shift() ?? this.lowJob;
    if (!job) return;
    if (job === this.lowJob) this.lowJob = null;

    this.activeId = job.id;
    this.pending.set(job.id, { resolve: job.resolve, reject: job.reject });
    try {
      const worker = this.getWorker();
      worker.postMessage({ ...job.payload, id: job.id }, job.transfer);
    } catch (error) {
      this.pending.delete(job.id);
      this.activeId = null;
      job.reject(error instanceof Error ? error : new Error(String(error)));
      this.pump();
    }
  }

  call<T>(
    payload: DistributiveOmit<Req, "id">,
    priority: "high" | "low" = "high",
    transfer: Transferable[] = [],
  ): Promise<T> {
    this.terminatePending = false;
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const job: QueuedJob<Req> = {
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
}

const sttRpc = new WorkerRpcClient<SttRequest, SttResponse>(
  () => new Worker(__STT_WORKER_URL__, { type: "module" }),
  "STT",
);
const translateRpc = new WorkerRpcClient<TranslateRequest, TranslateResponse>(
  () => new Worker(__TRANSLATE_WORKER_URL__, { type: "module" }),
  "Translate",
);

function sendTranscribe(
  priority: "high" | "low",
  modelId: WhisperModelId,
  audio: Float32Array,
  direction: Direction,
  prompt?: string,
) {
  const copy = audio.slice();
  return sttRpc.call<{ text: string }>(
    {
      type: "transcribe",
      modelId,
      audio: copy,
      direction,
      ...(prompt ? { prompt } : {}),
    },
    priority,
    [copy.buffer],
  );
}

export const sttClient = {
  onProgress: (listener: (event: WorkerProgressMessage) => void) =>
    sttRpc.onProgress(listener),
  onCrash: (listener: () => void) => sttRpc.onCrash(listener),
  getCapabilities: () =>
    sttRpc.call<WebGpuCapabilities>({ type: "capabilities" }),
  load: (modelId: WhisperModelId) =>
    sttRpc.call<{ ready: boolean }>({ type: "load", modelId }),
  transcribe: (
    modelId: WhisperModelId,
    audio: Float32Array,
    direction: Direction,
    prompt?: string,
  ) => sendTranscribe("high", modelId, audio, direction, prompt),
  transcribeInterim: (
    modelId: WhisperModelId,
    audio: Float32Array,
    direction: Direction,
    prompt?: string,
  ) => sendTranscribe("low", modelId, audio, direction, prompt),
  terminateWhenIdle: () => sttRpc.terminateWhenIdle(),
  terminateNow: (reason?: string) => sttRpc.terminateNow(reason),
};

export const translateClient = {
  onProgress: (listener: (event: WorkerProgressMessage) => void) =>
    translateRpc.onProgress(listener),
  onCrash: (listener: () => void) => translateRpc.onCrash(listener),
  load: () => translateRpc.call<{ ready: boolean }>({ type: "load" }),
  translate: (
    text: string,
    srcLang: Lang,
    tgtLang: Lang,
    options?: {
      context?: readonly TranslationContextItem[];
      glossary?: string;
      weeklyGlossary?: string;
      topic?: string;
      notes?: string;
    },
  ) =>
    translateRpc.call<{ text: string }>({
      type: "translate",
      text,
      srcLang,
      tgtLang,
      ...(options?.context ? { context: [...options.context] } : {}),
      ...(options?.glossary ? { glossary: options.glossary } : {}),
      ...(options?.weeklyGlossary
        ? { weeklyGlossary: options.weeklyGlossary }
        : {}),
      ...(options?.topic ? { topic: options.topic } : {}),
      ...(options?.notes ? { notes: options.notes } : {}),
    }),
  terminateWhenIdle: () => translateRpc.terminateWhenIdle(),
  terminateNow: (reason?: string) => translateRpc.terminateNow(reason),
};
