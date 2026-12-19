import { NextRequest } from "next/server";
import { hubConfigured, sendToHub, truncate, type HubEvent } from "@/lib/hub";

// Same-origin relay for browser errors (components/ErrorReporter.tsx).
// The browser posts here instead of straight to Project Hub so that:
//  - the hub key stays server-side (no NEXT_PUBLIC build arg),
//  - the prod CSP (connect-src 'self' …) needs no new origin,
//  - ad blockers that drop third-party error beacons don't eat the reports.
// Always answers 204 so it reveals nothing; the input is untrusted and is
// size-limited, whitelisted and rate-limited before it is forwarded.

const MAX_BODY_BYTES = 16 * 1024;
const MAX_EVENTS_PER_REQUEST = 10;
const PER_IP_PER_MIN = 20;
const GLOBAL_PER_MIN = 120; // hub allows 300/min per project, shared with server errors

const WINDOW_MS = 60_000;
let windowStart = 0;
let globalCount = 0;
const ipCounts = new Map<string, number>();

function allow(ip: string, n: number): number {
  const now = Date.now();
  if (now - windowStart > WINDOW_MS) {
    windowStart = now;
    globalCount = 0;
    ipCounts.clear();
  }
  const used = ipCounts.get(ip) || 0;
  const granted = Math.max(
    0,
    Math.min(n, PER_IP_PER_MIN - used, GLOBAL_PER_MIN - globalCount),
  );
  ipCounts.set(ip, used + granted);
  globalCount += granted;
  return granted;
}

const noContent = () => new Response(null, { status: 204 });

function cleanUrl(value: unknown): string | undefined {
  const raw = truncate(value, 2000);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    // Drop query and hash: they can carry personal data.
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
}

function toEvent(raw: unknown, userAgent: string | undefined): HubEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const message = truncate(r.message, 1000);
  if (!message) return null;

  const ctx = (r.context && typeof r.context === "object" ? r.context : {}) as Record<
    string,
    unknown
  >;

  return {
    message,
    level: r.level === "warning" || r.level === "info" ? r.level : "error",
    stack: truncate(r.stack, 8000),
    url: cleanUrl(r.url),
    source: "web",
    context: {
      kind: truncate(ctx.kind, 40),
      filename: cleanUrl(ctx.filename),
      line: typeof ctx.line === "number" ? ctx.line : undefined,
      column: typeof ctx.column === "number" ? ctx.column : undefined,
      digest: truncate(ctx.digest, 100),
      userAgent: truncate(userAgent, 300),
    },
  };
}

export async function POST(request: NextRequest) {
  try {
    if (!hubConfigured()) return noContent();

    // Browsers send Sec-Fetch-Site on beacons and fetches; refuse obvious
    // cross-site posts. Non-browser clients are still bounded by the limits.
    if (request.headers.get("sec-fetch-site") === "cross-site") return noContent();

    const length = Number(request.headers.get("content-length") || 0);
    if (length > MAX_BODY_BYTES) return noContent();

    const text = await request.text();
    if (!text || text.length > MAX_BODY_BYTES) return noContent();

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return noContent();
    }

    const userAgent = request.headers.get("user-agent") || undefined;
    const events = (Array.isArray(parsed) ? parsed : [parsed])
      .slice(0, MAX_EVENTS_PER_REQUEST)
      .map((e) => toEvent(e, userAgent))
      .filter((e): e is HubEvent => e !== null);
    if (events.length === 0) return noContent();

    const ip =
      request.headers.get("x-real-ip")?.trim() ||
      request.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ||
      "unknown";
    const granted = allow(ip, events.length);
    if (granted === 0) return noContent();

    await sendToHub(events.slice(0, granted));
  } catch {
    // Never surface reporting failures.
  }
  return noContent();
}
