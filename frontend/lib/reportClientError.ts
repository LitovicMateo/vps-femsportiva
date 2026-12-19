// Browser-side error reporting. Events go to the same-origin relay
// app/api/client-error/route.ts, which forwards them to Project Hub.
// Only active in production builds (NODE_ENV is inlined at build time).

const ENDPOINT = "/api/client-error";
const MAX_EVENTS_PER_PAGE = 10;

const ENABLED = process.env.NODE_ENV === "production";

const seen = new Set<string>();
let sent = 0;

const EXTENSION_RE = /(chrome|moz|safari|safari-web|ms-browser)-extension:\/\//i;
const IGNORED_MESSAGES = [
  /ResizeObserver loop/i,
  /^Script error\.?$/i,
  // Network flakiness on the visitor's side, not a bug in the site.
  /^Failed to fetch$/i,
  /^Load failed$/i,
  /^NetworkError when attempting to fetch resource\.?$/i,
  /^AbortError/i,
  /The (operation|user) (was|aborted)/i,
];

type ClientEvent = {
  message: string;
  level?: "error" | "warning" | "info";
  stack?: string;
  context?: {
    kind?: string;
    filename?: string;
    line?: number;
    column?: number;
    digest?: string;
  };
};

function isOwnScript(filename: string | undefined): boolean {
  if (!filename) return true; // inline or unknown: keep
  try {
    return new URL(filename, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

function isNoise(event: ClientEvent): boolean {
  const { message, stack, context } = event;
  if (!message) return true;
  if (IGNORED_MESSAGES.some((re) => re.test(message))) return true;
  if (EXTENSION_RE.test(stack || "") || EXTENSION_RE.test(context?.filename || "")) {
    return true;
  }
  // Errors thrown by third-party scripts (ads, analytics) are not ours to fix.
  if (!isOwnScript(context?.filename)) return true;
  return false;
}

function send(payload: string) {
  try {
    if (navigator.sendBeacon?.(ENDPOINT, payload)) return;
  } catch {
    // fall through to fetch
  }
  try {
    void fetch(ENDPOINT, {
      method: "POST",
      body: payload,
      headers: { "Content-Type": "text/plain" },
      keepalive: true,
    }).catch(() => {});
  } catch {
    // give up silently
  }
}

export function reportEvent(event: ClientEvent) {
  try {
    if (!ENABLED || typeof window === "undefined") return;
    if (sent >= MAX_EVENTS_PER_PAGE || isNoise(event)) return;

    const topFrame = (event.stack || "").split("\n").find((l) => /\d+:\d+/.test(l)) || "";
    const key = `${event.message}|${topFrame.trim()}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent += 1;

    send(
      JSON.stringify({
        ...event,
        message: event.message.slice(0, 1000),
        stack: event.stack?.slice(0, 8000),
        url: location.href,
      }),
    );
  } catch {
    // Reporting must never throw.
  }
}

/** Report an error caught by a React error boundary (app/error.tsx etc.). */
export function reportClientError(error: unknown, kind = "boundary") {
  const err = error instanceof Error ? error : new Error(String(error));
  const digest = (err as Error & { digest?: string }).digest;
  // A digest means the error happened on the server, where instrumentation.ts
  // already reported it with the full stack.
  if (digest) return;
  reportEvent({ message: err.message || err.name, stack: err.stack, context: { kind } });
}

function onError(e: ErrorEvent) {
  const err = e.error instanceof Error ? e.error : undefined;
  reportEvent({
    message: err?.message || e.message || "",
    stack: err?.stack,
    context: {
      kind: "error",
      filename: e.filename || undefined,
      line: e.lineno || undefined,
      column: e.colno || undefined,
    },
  });
}

function onRejection(e: PromiseRejectionEvent) {
  const reason = e.reason;
  if (reason === undefined || reason === null) return;
  if (reason instanceof Error) {
    if (reason.name === "AbortError") return;
    reportEvent({
      message: reason.message || reason.name,
      stack: reason.stack,
      context: { kind: "unhandledrejection" },
    });
    return;
  }
  let message: string;
  try {
    message = typeof reason === "string" ? reason : JSON.stringify(reason);
  } catch {
    message = String(reason);
  }
  reportEvent({
    message: `Unhandled rejection: ${message}`,
    context: { kind: "unhandledrejection" },
  });
}

let installed = false;

/** Install global listeners once per page load. Returns a cleanup function. */
export function installErrorListeners(): () => void {
  if (!ENABLED || installed || typeof window === "undefined") return () => {};
  installed = true;
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    installed = false;
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
