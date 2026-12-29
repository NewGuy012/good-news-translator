import type { ChatMessage } from "../../shared/ai.ts";
import type {
  AudioCodec,
  Direction,
  Lang,
  SupertonicVoiceId,
} from "../../shared/protocol.ts";
import type { SttRequest } from "../workers/stt.worker.ts";
import type { TranslateRequest } from "../workers/translate.worker.ts";
import type { TtsRequest } from "../workers/tts.worker.ts";
import type {
  WorkerChunkMessage,
  WorkerProgressMessage,
  WorkerRpcResponse,
} from "../workers/worker-utils.ts";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  onDelta?: (text: string) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface QueuedJob<Req> {
  id: number;
  payload: DistributiveOmit<Req, "id">;
  transfer: Transferable[];
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  onDelta?: (text: string) => void;
  dropValue?: unknown;
  timeoutMs?: number;
  crashOnTimeout?: boolean;
}

export class WorkerRpcClient<
  Req extends { id: number },
  Res extends WorkerRpcResponse = WorkerRpcResponse,
> {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private highQueue: Array<QueuedJob<Req>> = [];
  private lowJob: QueuedJob<Req> | null = null;
  private activeId: number | null = null;
  private terminatePending = false;
  private listeners = new Set<(event: WorkerProgressMessage) => void>();
  private chunkListeners = new Set<(event: WorkerChunkMessage) => void>();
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

  onChunk(listener: (event: WorkerChunkMessage) => void): () => void {
    this.chunkListeners.add(listener);
    return () => this.chunkListeners.delete(listener);
  }

  onCrash(listener: () => void): () => void {
    this.crashListeners.add(listener);
    return () => this.crashListeners.delete(listener);
  }

  notify(payload: unknown, transfer: Transferable[] = []): void {
    if (!this.worker) return;
    try {
      this.worker.postMessage(payload, transfer);
    } catch {
      // Ignore postMessage errors on a terminating worker.
    }
  }

  ensureStarted(): void {
    this.getWorker();
  }

  private settleDroppedLow(job: QueuedJob<Req> | null): void {
    if (!job) return;
    if ("dropValue" in job) {
      job.resolve(job.dropValue);
    } else {
      job.reject(new Error(`${this.label} low-priority job superseded.`));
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
      if (entry.timer !== undefined) clearTimeout(entry.timer);
      entry.reject(new Error(message));
    }
    for (const job of queuedJobs) {
      job.reject(new Error(message));
    }
    this.settleDroppedLow(droppedLow);
  }

  terminateWhenIdle(): void {
    this.settleDroppedLow(this.lowJob);
    this.lowJob = null;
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
      if ("type" in msg && msg.type === "delta") {
        this.pending.get(msg.id)?.onDelta?.(msg.text);
        return;
      }
      if ("type" in msg && msg.type === "chunk") {
        for (const listener of this.chunkListeners) listener(msg);
        return;
      }
      if (!("id" in msg)) {
        for (const listener of this.listeners) listener(msg);
        return;
      }
      const entry = this.pending.get(msg.id);
      if (entry) {
        if (entry.timer !== undefined) clearTimeout(entry.timer);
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
    const pendingCall: PendingCall = {
      resolve: job.resolve,
      reject: job.reject,
      onDelta: job.onDelta,
    };
    if (job.timeoutMs && job.timeoutMs > 0) {
      pendingCall.timer = setTimeout(() => {
        if (!this.pending.has(job.id)) return;
        const message = `${this.label} worker timed out after ${job.timeoutMs}ms.`;
        // Terminate wedged workers so subsequent jobs do not queue behind a hung GPU call.
        if (job.crashOnTimeout && this.worker) {
          this.crashWorker(this.worker, message);
          return;
        }
        this.pending.delete(job.id);
        job.reject(new Error(message));
        if (this.activeId === job.id) {
          this.activeId = null;
          this.pump();
        }
      }, job.timeoutMs);
    }
    this.pending.set(job.id, pendingCall);
    try {
      const worker = this.getWorker();
      worker.postMessage({ ...job.payload, id: job.id }, job.transfer);
    } catch (error) {
      if (pendingCall.timer !== undefined) clearTimeout(pendingCall.timer);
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
    onDelta?: (text: string) => void,
    options?: {
      dropValue?: T;
      timeoutMs?: number;
      crashOnTimeout?: boolean;
    },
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
        onDelta,
        ...(options && "dropValue" in options
          ? { dropValue: options.dropValue }
          : {}),
        ...(options?.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        ...(options?.crashOnTimeout ? { crashOnTimeout: true } : {}),
      };
      if (priority === "high") {
        // Drop any stale queued interim preview whenever a final/load job arrives.
        this.settleDroppedLow(this.lowJob);
        this.lowJob = null;
        this.highQueue.push(job);
      } else {
        this.settleDroppedLow(this.lowJob);
        this.lowJob = job;
      }
      this.pump();
    });
  }
}

const sttRpc = new WorkerRpcClient<SttRequest>(
  () => new Worker(__STT_WORKER_URL__, { type: "module" }),
  "STT",
);
const translateRpc = new WorkerRpcClient<TranslateRequest>(
  () => new Worker(__TRANSLATE_WORKER_URL__, { type: "module" }),
  "Translate",
);
const ttsRpc = new WorkerRpcClient<TtsRequest>(
  () => new Worker(__TTS_WORKER_URL__, { type: "module" }),
  "TTS",
);

function sendTranscribe(
  priority: "high" | "low",
  audio: Float32Array,
  direction: Direction,
) {
  const ownBuffer =
    audio.byteOffset === 0 &&
    audio.byteLength === audio.buffer.byteLength &&
    audio.buffer instanceof ArrayBuffer;
  const payload = ownBuffer ? audio : audio.slice();
  return sttRpc.call<{ text: string }>(
    {
      type: "transcribe",
      audio: payload,
      direction,
    },
    priority,
    [payload.buffer],
    undefined,
    priority === "low"
      ? { dropValue: { text: "" }, timeoutMs: 30_000, crashOnTimeout: true }
      : { timeoutMs: 30_000, crashOnTimeout: true },
  );
}

export const sttClient = {
  onProgress: (listener: (event: WorkerProgressMessage) => void) =>
    sttRpc.onProgress(listener),
  onCrash: (listener: () => void) => sttRpc.onCrash(listener),
  load: () => sttRpc.call<{ ready: boolean }>({ type: "load" }),
  transcribe: (audio: Float32Array, direction: Direction) =>
    sendTranscribe("high", audio, direction),
  transcribeInterim: (audio: Float32Array, direction: Direction) =>
    sendTranscribe("low", audio, direction),
  terminateWhenIdle: () => sttRpc.terminateWhenIdle(),
  terminateNow: (reason?: string) => sttRpc.terminateNow(reason),
};

export const translateClient = {
  onProgress: (listener: (event: WorkerProgressMessage) => void) =>
    translateRpc.onProgress(listener),
  onCrash: (listener: () => void) => translateRpc.onCrash(listener),
  load: (warmupMessages?: ChatMessage[]) =>
    translateRpc.call<{ ready: boolean }>({
      type: "load",
      ...(warmupMessages ? { warmupMessages } : {}),
    }),
  translate: (
    messages: ChatMessage[],
    maxNewTokens: number,
    options?: {
      onDelta?: (partialText: string) => void;
    },
  ) =>
    translateRpc.call<{ text: string }>(
      {
        type: "translate",
        messages,
        maxNewTokens,
      },
      "high",
      [],
      options?.onDelta,
      { timeoutMs: 45_000, crashOnTimeout: true },
    ),
  terminateWhenIdle: () => translateRpc.terminateWhenIdle(),
  terminateNow: (reason?: string) => translateRpc.terminateNow(reason),
};

export const ttsClient = {
  onProgress: (listener: (event: WorkerProgressMessage) => void) =>
    ttsRpc.onProgress(listener),
  onCrash: (listener: () => void) => ttsRpc.onCrash(listener),
  load: () =>
    ttsRpc.call<{ ready: boolean; backend: "webgpu" | "wasm" }>({
      type: "load",
    }),
  synthesize: (text: string, lang: Lang, voice: SupertonicVoiceId) =>
    ttsRpc.call<{ bytes: Uint8Array; codec: AudioCodec }>(
      {
        type: "synthesize",
        text,
        lang,
        voice,
      },
      "high",
      [],
      undefined,
      { timeoutMs: 30_000, crashOnTimeout: true },
    ),
  terminateWhenIdle: () => ttsRpc.terminateWhenIdle(),
  terminateNow: (reason?: string) => ttsRpc.terminateNow(reason),
};
