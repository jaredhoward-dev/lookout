/**
 * POST /ai-digest
 *
 * Body: { "kind": "weekly-review" | "thesis-check" | "note-patterns" }
 * Auth: the caller's Supabase JWT in `Authorization: Bearer <token>`.
 *
 * Thin transport wrapper only — every decision lives in _shared/ai/handler.ts,
 * which is unit-tested against a fake store and a fake provider stream. This file
 * reads env, identifies the caller, and shapes the response.
 *
 * The assistant behind this endpoint is a research assistant and journal, not a
 * stock picker: it summarises against theses the user wrote, flags exit
 * conditions the user wrote, drafts a digest, and notices repetition. See
 * _shared/ai/system_prompt.ts.
 */

import { describeFailure } from "../_shared/ai/failures.ts";
import { handleDigest } from "../_shared/ai/handler.ts";
import { type Provider, providerFromEnv } from "../_shared/ai/providers.ts";
import { PostgrestDigestStore } from "../_shared/ai/store.ts";
import { DIGEST_KINDS, requestedKind } from "../_shared/ai/types.ts";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

/**
 * Resolve the caller from their own token. The user id is never taken from the
 * request body — the store runs with the service role, so a client that could
 * name its own user id could have anyone's journal summarised back to it.
 */
async function resolveCaller(
  supabaseUrl: string,
  anonKey: string,
  authHeader: string,
): Promise<string | null> {
  const response = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: authHeader },
  });
  if (!response.ok) return null;

  const user = await response.json() as { id?: string };
  return typeof user.id === "string" && user.id !== "" ? user.id : null;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

  const authHeader = request.headers.get("Authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return json({ error: "missing bearer token" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return json({ error: "function is not configured" }, 500);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ error: "body must be JSON" }, 400);
  }

  const kind = requestedKind(payload);
  if (kind === null) {
    return json({ error: "unknown or missing kind", kinds: DIGEST_KINDS }, 400);
  }

  const userId = await resolveCaller(supabaseUrl, anonKey, authHeader);
  if (userId === null) return json({ error: "invalid token" }, 401);

  // Provider selection is env-only and defaults to the local Ollama, so a dev
  // clone with no configuration works and never needs a paid key.
  let provider: Provider;
  try {
    provider = providerFromEnv({
      AI_PROVIDER: Deno.env.get("AI_PROVIDER"),
      AI_MODEL: Deno.env.get("AI_MODEL"),
      OLLAMA_BASE_URL: Deno.env.get("OLLAMA_BASE_URL"),
      ANTHROPIC_API_KEY: Deno.env.get("ANTHROPIC_API_KEY"),
      ANTHROPIC_BASE_URL: Deno.env.get("ANTHROPIC_BASE_URL"),
    });
  } catch (error) {
    // The message names the missing variable, never its value.
    console.error("ai provider is misconfigured", error);
    const failure = describeFailure(error);
    return json(failure.body, failure.status);
  }

  const store = new PostgrestDigestStore(supabaseUrl, serviceRoleKey);

  try {
    const result = await handleDigest(userId, { kind, store, provider });
    return json(result);
  } catch (error) {
    const failure = describeFailure(error);
    if (failure.status >= 500) console.error("digest failed", error);
    return json(failure.body, failure.status);
  }
});
