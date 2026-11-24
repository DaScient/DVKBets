import crypto from 'crypto';
import type { DeskChatRequest, DeskChatResponse } from '../src/types/chatbot.ts';
import type { DvkChatJobSnapshot, DvkChatJobStatus } from '../src/types/dvk.ts';
import { parseIntent, runTradingDeskChat } from './chatbotAgent.ts';

type JobSubscriber = (snapshot: DvkChatJobSnapshot) => void;

interface InternalChatJob {
  jobId: string;
  clientRequestId?: string;
  status: DvkChatJobStatus;
  stage: string;
  stageDetail?: string;
  createdAtMs: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  result: DeskChatResponse | null;
  error: string | null;
  subscribers: Set<JobSubscriber>;
}

const JOB_TTL_MS = 60 * 60 * 1000; // 1 hour retention after update
const MAX_JOBS = 120;
const MAX_CONCURRENT_RUNNING = 20;
const MAX_SUBSCRIBERS_PER_JOB = 6;
const CLIENT_REQ_DEDUPE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const JOB_ID_REGEX = /^[a-zA-Z0-9_-]{20,64}$/;
const CLIENT_REQ_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;

const jobs = new Map<string, InternalChatJob>();
const clientReqIndex = new Map<string, { jobId: string; createdAtMs: number }>();

export class ChatJobCapacityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatJobCapacityError';
  }
}

export function isValidJobId(raw: unknown): raw is string {
  return typeof raw === 'string' && JOB_ID_REGEX.test(raw);
}

export function normalizeClientRequestId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return CLIENT_REQ_ID_REGEX.test(trimmed) ? trimmed : undefined;
}

function toSnapshot(job: InternalChatJob): DvkChatJobSnapshot {
  const endMs = job.completedAt ? Date.parse(job.completedAt) : Date.now();
  return {
    jobId: job.jobId,
    clientRequestId: job.clientRequestId,
    status: job.status,
    stage: job.stage,
    stageDetail: job.stageDetail,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
    elapsedMs: Math.max(0, endMs - job.createdAtMs),
    result: job.status === 'completed' ? job.result : null,
    error: job.error,
  };
}

function notifySubscribers(job: InternalChatJob): void {
  if (job.subscribers.size === 0) return;
  const snap = toSnapshot(job);
  for (const fn of Array.from(job.subscribers)) {
    try {
      fn(snap);
    } catch {
      // Ignore individual subscriber delivery errors
    }
  }
}

function pruneJobs(): void {
  const now = Date.now();

  for (const [reqId, entry] of clientReqIndex.entries()) {
    if (now - entry.createdAtMs > CLIENT_REQ_DEDUPE_TTL_MS || !jobs.has(entry.jobId)) {
      clientReqIndex.delete(reqId);
    }
  }

  for (const [id, job] of jobs.entries()) {
    const updatedMs = Date.parse(job.updatedAt) || job.createdAtMs;
    if (job.status !== 'running' && now - updatedMs > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }

  if (jobs.size > MAX_JOBS) {
    const sorted = Array.from(jobs.values()).sort((a, b) => a.createdAtMs - b.createdAtMs);
    for (const candidate of sorted) {
      if (jobs.size <= MAX_JOBS) break;
      if (candidate.status !== 'running') {
        jobs.delete(candidate.jobId);
      }
    }
  }
}

/**
 * Creates a detached server-side chat execution job that survives client tab switches,
 * mobile backgrounding, network drops, and page reloads.
 */
export function createChatJob(
  request: DeskChatRequest,
  clientRequestId?: string
): DvkChatJobSnapshot {
  pruneJobs();

  const normalizedReqId = normalizeClientRequestId(clientRequestId);
  if (normalizedReqId) {
    const existingRef = clientReqIndex.get(normalizedReqId);
    if (existingRef) {
      const existingJob = jobs.get(existingRef.jobId);
      if (existingJob) {
        return toSnapshot(existingJob);
      }
    }
  }

  let runningCount = 0;
  for (const existing of jobs.values()) {
    if (existing.status === 'running') runningCount++;
  }
  if (runningCount >= MAX_CONCURRENT_RUNNING) {
    throw new ChatJobCapacityError(
      'Too many trading desk analyses are running concurrently. Please retry in a few seconds.'
    );
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const jobId = crypto.randomBytes(24).toString('base64url');

  const initialIntent = parseIntent(request.message || '', {
    domainFocus: request.domainFocus,
    bankroll: request.bankroll,
    userState: request.userState,
    hasHistory: Array.isArray(request.history) && request.history.length > 0,
  });
  const initialStage =
    initialIntent.responseMode === 'small_talk' || initialIntent.responseMode === 'concept_qa'
      ? 'Thinking…'
      : initialIntent.responseMode === 'targeted_lookup'
        ? 'Checking live market data…'
        : 'Researching live multi-book feeds…';

  const job: InternalChatJob = {
    jobId,
    clientRequestId: normalizedReqId,
    status: 'running',
    stage: initialStage,
    stageDetail: undefined,
    createdAtMs: nowMs,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
    result: null,
    error: null,
    subscribers: new Set(),
  };

  jobs.set(jobId, job);
  if (normalizedReqId) {
    clientReqIndex.set(normalizedReqId, { jobId, createdAtMs: nowMs });
  }

  // Launch asynchronously, completely decoupled from the HTTP request lifecycle
  void (async () => {
    try {
      const result = await runTradingDeskChat(request, {
        onProgress: (stage, detail) => {
          if (job.status !== 'running') return;
          job.stage = stage;
          job.stageDetail = detail;
          job.updatedAt = new Date().toISOString();
          notifySubscribers(job);
        },
      });

      if (job.status !== 'running') {
        // Job was explicitly cancelled while running
        return;
      }

      const doneIso = new Date().toISOString();
      job.updatedAt = doneIso;
      job.completedAt = doneIso;

      if (result.ok) {
        job.status = 'completed';
        job.stage = 'Completed';
        job.stageDetail = undefined;
        job.result = result;
        job.error = null;
      } else {
        job.status = 'failed';
        job.stage = 'Failed';
        job.result = result;
        job.error = result.error || 'Unable to generate trading desk response.';
      }
      notifySubscribers(job);
    } catch (err) {
      if (job.status !== 'running') return;
      const doneIso = new Date().toISOString();
      job.status = 'failed';
      job.stage = 'Failed';
      job.updatedAt = doneIso;
      job.completedAt = doneIso;
      job.error =
        err instanceof Error
          ? err.message.slice(0, 320)
          : 'Unexpected server error while running trading desk analysis.';
      notifySubscribers(job);
    } finally {
      job.subscribers.clear();
    }
  })();

  return toSnapshot(job);
}

export function getChatJob(jobId: string): DvkChatJobSnapshot | null {
  if (!isValidJobId(jobId)) return null;
  pruneJobs();
  const job = jobs.get(jobId);
  if (!job) return null;
  return toSnapshot(job);
}

export function cancelChatJob(jobId: string): DvkChatJobSnapshot | null {
  if (!isValidJobId(jobId)) return null;
  const job = jobs.get(jobId);
  if (!job) return null;
  if (job.status === 'running') {
    const doneIso = new Date().toISOString();
    job.status = 'cancelled';
    job.stage = 'Cancelled by user';
    job.updatedAt = doneIso;
    job.completedAt = doneIso;
    notifySubscribers(job);
    job.subscribers.clear();
  }
  return toSnapshot(job);
}

export function subscribeToChatJob(
  jobId: string,
  listener: JobSubscriber
): { snapshot: DvkChatJobSnapshot; unsubscribe: () => void } | null {
  if (!isValidJobId(jobId)) return null;
  const job = jobs.get(jobId);
  if (!job) return null;

  const snapshot = toSnapshot(job);
  if (job.status !== 'running') {
    return { snapshot, unsubscribe: () => {} };
  }

  if (job.subscribers.size >= MAX_SUBSCRIBERS_PER_JOB) {
    // Evict oldest subscriber to avoid unbounded growth on reconnect storms
    const oldest = job.subscribers.values().next().value;
    if (oldest) job.subscribers.delete(oldest);
  }
  job.subscribers.add(listener);

  return {
    snapshot,
    unsubscribe: () => {
      job.subscribers.delete(listener);
    },
  };
}
