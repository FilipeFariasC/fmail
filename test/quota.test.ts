import { describe, expect, it } from "vitest";
import { allocateQuota } from "../src/domain/quota";

describe("allocateQuota", () => {
  it("allocates 2/3 and 1/3 when both providers are active", () => {
    expect(
      allocateQuota(
        [
          { broker: "aws-ses", weight: 2 },
          { broker: "cloudflare-email", weight: 1 },
        ],
        300,
      ),
    ).toEqual([
      { broker: "aws-ses", weight: 2, limit: 200 },
      { broker: "cloudflare-email", weight: 1, limit: 100 },
    ]);
  });

  it("gives the full allocation to a single active provider", () => {
    expect(allocateQuota([{ broker: "aws-ses", weight: 2 }], 300)).toEqual([
      { broker: "aws-ses", weight: 2, limit: 300 },
    ]);
  });

  it("distributes the remainder in provider order", () => {
    expect(
      allocateQuota(
        [
          { broker: "aws-ses", weight: 1 },
          { broker: "cloudflare-email", weight: 1 },
        ],
        301,
      ),
    ).toEqual([
      { broker: "aws-ses", weight: 1, limit: 151 },
      { broker: "cloudflare-email", weight: 1, limit: 150 },
    ]);
  });

  it("rejects invalid weights", () => {
    expect(() => allocateQuota([{ broker: "aws-ses", weight: 0 }], 300)).toThrow();
  });
});
