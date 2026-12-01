/**
 * Concurrent firing orchestration: fire N identical requests via Promise.all,
 * recording per-request timing (offset from fire start, duration, status, body).
 */
import type { FireSpec, HttpStep, RequestRecord } from "./types";

/** Response bodies are truncated to this many characters in records/reports. */
const BODY_LIMIT = 300;

export interface SingleResponse {
  status: number | null;
  ok: boolean;
  json?: unknown;
  text?: string;
  error?: string;
}

export function urlFor(baseUrl: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return base + (path.startsWith("/") ? path : "/" + path);
}

function parseBody(text: string): unknown | undefined {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function is2xx(status: number | null): boolean {
  return status !== null && status >= 200 && status < 300;
}

/** A single request; used for setup steps, verify calls and health probes. */
export async function sendOnce(baseUrl: string, step: HttpStep, timeoutMs = 10000): Promise<SingleResponse> {
  const method = (step.method || "GET").toUpperCase();
  const hasBody = step.body !== undefined && method !== "GET" && method !== "HEAD";
  try {
    const res = await fetch(urlFor(baseUrl, step.path), {
      method,
      headers: hasBody ? { "content-type": "application/json" } : undefined,
      body: hasBody ? JSON.stringify(step.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    return { status: res.status, ok: is2xx(res.status), json: parseBody(text), text };
  } catch (err) {
    return { status: null, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function fireOne(baseUrl: string, step: HttpStep, index: number, fireStart: number): Promise<RequestRecord> {
  const startedAt = performance.now() - fireStart;
  const res = await sendOnce(baseUrl, step);
  const durationMs = performance.now() - fireStart - startedAt;
  let body: string | null = null;
  if (res.text !== undefined) body = res.json !== undefined ? JSON.stringify(res.json) : res.text;
  else if (res.error) body = res.error;
  if (body !== null && body.length > BODY_LIMIT) body = body.slice(0, BODY_LIMIT) + "…";
  return { index, startedAt, durationMs, status: res.status, ok: res.ok, body };
}

/**
 * Fire `spec.count` identical requests as concurrently as the runtime allows.
 * All requests are dispatched in the same tick via Promise.all.
 */
export async function fireConcurrent(baseUrl: string, spec: FireSpec): Promise<RequestRecord[]> {
  const fireStart = performance.now();
  const tasks: Promise<RequestRecord>[] = [];
  for (let i = 0; i < spec.count; i++) tasks.push(fireOne(baseUrl, spec.request, i, fireStart));
  return Promise.all(tasks);
}
