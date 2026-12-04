/** Shared CSRF boundary for state-changing JSON API requests. */
export function isSameOriginJson(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  const contentType = request.headers.get("Content-Type") ?? "";
  return origin === url.origin &&
    /^application\/json(?:\s*;|\s*$)/i.test(contentType.trim());
}

/** Bound every state-changing JSON body before route-specific parsing. */
export async function hasBoundedJsonBody(request: Request, maxBytes = 1_048_576): Promise<boolean> {
  const declared = request.headers.get("Content-Length");
  if (declared !== null) {
    if (!/^\d+$/.test(declared)) return false;
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length > maxBytes) return false;
  }
  if (!request.body) return true;
  const reader = request.clone().body?.getReader();
  if (!reader) return true;
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return true;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel("request_body_too_large").catch(() => undefined);
        return false;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
