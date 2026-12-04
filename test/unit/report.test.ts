import { describe, expect, it } from "vitest";
import { envelope, sentryEndpoint } from "../../src/services/report.js";

describe("Sentry reporter", () => {
  it("is off without a valid DSN", () => {
    expect(sentryEndpoint(undefined)).toBeNull();
    expect(sentryEndpoint("nope")).toBeNull();
  });
  it("builds the envelope URL from the DSN", () => {
    expect(sentryEndpoint("https://k1@o9.ingest.sentry.io/123")).toBe(
      "https://o9.ingest.sentry.io/api/123/envelope/?sentry_key=k1&sentry_version=7",
    );
  });
  it("sends the error and route, nothing from the request body", () => {
    const [, item, ev] = envelope(new TypeError("x is undefined"), { requestId: "r1", method: "GET", route: "/v1/home" }).split("\n");
    expect(JSON.parse(item as string)).toEqual({ type: "event" });
    const e = JSON.parse(ev as string);
    expect(e.transaction).toBe("GET /v1/home");
    expect(e.tags.requestId).toBe("r1");
    expect(e.exception.values[0]).toEqual({ type: "TypeError", value: "x is undefined" });
  });
});
