import type { Instrumentation } from "next";

// Reports uncaught server errors (render, route handlers, server actions,
// proxy) to Project Hub. See lib/hub.ts for the env vars. Never throws.
export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  try {
    const { sendToHub, hubConfigured } = await import("./lib/hub");
    if (!hubConfigured()) return;

    const err =
      error instanceof Error ? error : new Error(String(error ?? "Unknown error"));
    const digest = (err as Error & { digest?: string }).digest;

    // Only the path, no query string or headers: they can carry personal data.
    const path = request.path.split("?")[0];
    const site = (process.env.NEXT_PUBLIC_SITE_URL || "").replace(/\/$/, "");

    await sendToHub({
      message: err.message || err.name || "Server error",
      stack: err.stack,
      url: site ? `${site}${path}` : path,
      source: "server",
      context: {
        method: request.method,
        routePath: context.routePath,
        routeType: context.routeType,
        routerKind: context.routerKind,
        renderSource: context.renderSource,
        revalidateReason: context.revalidateReason,
        digest,
      },
    });
  } catch {
    // Reporting must never affect the request.
  }
};
