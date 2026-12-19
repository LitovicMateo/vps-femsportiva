// Server-side error reporting to Project Hub (POST /api/ingest).
//
// Configured only at runtime through server env vars, so the key never ends up
// in the browser bundle:
//   HUB_INGEST_URL  e.g. https://project-hub-xi-smoky.vercel.app/api/ingest
//   HUB_INGEST_KEY  per-project ingest key
//   APP_ENV         environment label (production / staging)
//   APP_RELEASE     release label, normally the git sha baked in at build time
//
// With either URL or key missing, reporting is a no-op. Every failure is
// swallowed: reporting must never break or slow down a request.

export type HubLevel = "error" | "warning" | "info";

export type HubEvent = {
  message: string;
  level?: HubLevel;
  stack?: string;
  url?: string;
  source?: string;
  environment?: string;
  release?: string;
  context?: Record<string, unknown>;
};

const TIMEOUT_MS = 2500;
const MAX_MESSAGE = 1000;
const MAX_STACK = 8000;

export function hubConfigured(): boolean {
  return Boolean(process.env.HUB_INGEST_URL && process.env.HUB_INGEST_KEY);
}

export function truncate(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function normalize(event: HubEvent): HubEvent {
  return {
    ...event,
    message: truncate(event.message, MAX_MESSAGE) || "Unknown error",
    stack: truncate(event.stack, MAX_STACK),
    level: event.level || "error",
    environment:
      event.environment || process.env.APP_ENV || process.env.NODE_ENV,
    release: event.release || process.env.APP_RELEASE || undefined,
  };
}

/** Send one event or a batch (max 20). Resolves to true on a 202. */
export async function sendToHub(events: HubEvent | HubEvent[]): Promise<boolean> {
  const url = process.env.HUB_INGEST_URL;
  const key = process.env.HUB_INGEST_KEY;
  if (!url || !key) return false;

  const list = (Array.isArray(events) ? events : [events])
    .slice(0, 20)
    .map(normalize);
  if (list.length === 0) return false;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hub-Key": key },
      body: JSON.stringify(list.length === 1 ? list[0] : list),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    return res.status === 202;
  } catch {
    return false;
  }
}
