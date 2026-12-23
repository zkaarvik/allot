import { describe, expect, it } from "vitest";
import { isDailyLimit, nextUtcDay } from "./dailyLimit";

describe("Cloudflare's daily limit", () => {
  it("is recognised from D1's messages, wherever they are in the error's causes", () => {
    const messages = [
      "D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.",
      "Your account has reached its daily D1 Free tier row write limit.",
      "D1_ERROR: Your account has exceeded D1's free tier daily row read limit.",
    ];
    for (const message of messages) {
      expect(isDailyLimit(new Error(message)), message).toBe(true);
      expect(isDailyLimit(new Error("Failed query", { cause: new Error(message) }))).toBe(true);
    }
    expect(isDailyLimit(new Error("D1_ERROR: FOREIGN KEY constraint failed"))).toBe(false);
  });

  it("starts again at midnight UTC", () => {
    expect(nextUtcDay(Date.parse("2026-12-21T17:30:00Z"))).toBe(Date.parse("2026-12-22T00:00:00Z"));
    expect(nextUtcDay(Date.parse("2026-12-22T00:00:00Z"))).toBe(Date.parse("2026-12-23T00:00:00Z"));
  });
});
