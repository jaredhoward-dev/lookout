import { assertEquals } from "@std/assert";
import { DisclosureNotAcceptedError } from "./disclosure.ts";
import { describeFailure } from "./failures.ts";
import { EmptyDigestError, EmptyGroundingError } from "./handler.ts";
import {
  IncompleteResponseError,
  ModelNotInstalledError,
  ProviderConfigError,
  ProviderError,
} from "./providers.ts";
import { requestedKind } from "./types.ts";

Deno.test("each failure keeps its own status and code", () => {
  const cases: Array<[unknown, number, string | undefined]> = [
    [new DisclosureNotAcceptedError(1, null), 403, "disclosure_required"],
    [new EmptyGroundingError(), 422, "empty_journal"],
    [new ProviderConfigError("no key"), 503, "ai_unavailable"],
    [new ModelNotInstalledError("pull it", "llama3.2"), 503, "model_not_installed"],
    [new IncompleteResponseError("anthropic", "refused", "refusal", 5), 502, "incomplete_response"],
    [new EmptyDigestError(), 502, "empty_response"],
    [new ProviderError("upstream said no", 429), 502, "provider_failed"],
    [new Error("boom"), 500, undefined],
  ];

  for (const [error, status, code] of cases) {
    const failure = describeFailure(error);
    assertEquals([failure.status, failure.body.code], [status, code]);
  }
});

Deno.test("upstream and configuration detail stays out of the response", () => {
  for (const error of [new ProviderError("SECRET-DETAIL"), new ProviderConfigError("SECRET-DETAIL")]) {
    assertEquals(JSON.stringify(describeFailure(error)).includes("SECRET-DETAIL"), false);
  }
});

Deno.test("any JSON body yields a known kind or null, never a throw", () => {
  assertEquals(requestedKind({ kind: "thesis-check" }), "thesis-check");
  for (const body of [null, 5, "weekly-review", [], {}, { kind: 1 }, { kind: "predict" }]) {
    assertEquals(requestedKind(body), null);
  }
});
