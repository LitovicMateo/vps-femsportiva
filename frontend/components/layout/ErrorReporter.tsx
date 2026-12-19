"use client";

import { useEffect } from "react";
import { installErrorListeners } from "@/lib/reportClientError";

/**
 * Mounted once in the root layout. Sends uncaught browser errors and
 * unhandled promise rejections to Project Hub via /api/client-error.
 * Renders nothing.
 */
export default function ErrorReporter() {
  useEffect(() => installErrorListeners(), []);
  return null;
}
