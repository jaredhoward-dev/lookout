/**
 * What the client is told when a digest fails.
 *
 * Out of the transport wrapper so it can be tested: the status and `code` are
 * the contract a client branches on. Upstream detail goes to the log only.
 */

import { DisclosureNotAcceptedError } from "./disclosure.ts";
import { EmptyDigestError, EmptyGroundingError } from "./handler.ts";
import {
  IncompleteResponseError,
  ModelNotInstalledError,
  ProviderConfigError,
  ProviderError,
} from "./providers.ts";

export interface Failure {
  status: number;
  body: Record<string, unknown>;
}

export function describeFailure(error: unknown): Failure {
  if (error instanceof DisclosureNotAcceptedError) {
    return {
      status: 403,
      body: {
        error: error.message,
        code: "disclosure_required",
        requiredVersion: error.requiredVersion,
        acceptedVersion: error.acceptedVersion,
      },
    };
  }
  if (error instanceof EmptyGroundingError) {
    return { status: 422, body: { error: error.message, code: "empty_journal" } };
  }
  if (error instanceof ProviderConfigError) {
    return { status: 503, body: { error: "the assistant is unavailable", code: "ai_unavailable" } };
  }
  // The next two are ProviderErrors, so they must be checked before it.
  if (error instanceof ModelNotInstalledError) {
    // Actionable and operator-facing: it names a model, not a credential.
    return { status: 503, body: { error: error.message, code: "model_not_installed" } };
  }
  if (error instanceof IncompleteResponseError) {
    return {
      status: 502,
      body: {
        error: "the model did not finish the digest, so it was not saved",
        code: "incomplete_response",
        reason: error.reason,
      },
    };
  }
  if (error instanceof EmptyDigestError) {
    return { status: 502, body: { error: error.message, code: "empty_response" } };
  }
  if (error instanceof ProviderError) {
    return { status: 502, body: { error: "the model provider failed", code: "provider_failed" } };
  }
  return { status: 500, body: { error: "digest failed" } };
}
