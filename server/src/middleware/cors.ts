import type { Request } from "express";
import type { CorsOptionsDelegate } from "cors";
import {
  createCorsDelegate as coreCreateCorsDelegate,
  isCorsOriginAllowed,
  parseAllowedOrigins,
  type CorsDelegateOptions,
} from "@zebra/core/server";

// Re-export shared CORS utilities from @zebra/core/server for single source of truth
export { isCorsOriginAllowed, parseAllowedOrigins };

/**
 * Create a per-request CORS options delegate backed by @zebra/core/server.
 * Honors forwarded host/protocol headers only when `trustProxy` is enabled.
 */
export function createCorsDelegate(
  allowedOrigins: readonly string[],
  options: CorsDelegateOptions = {},
): CorsOptionsDelegate<Request> {
  return coreCreateCorsDelegate(
    allowedOrigins,
    options,
  ) as CorsOptionsDelegate<Request>;
}
