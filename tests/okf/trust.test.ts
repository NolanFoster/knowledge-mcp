import { describe, expect, it } from "vitest";
import {
  computeTrustFreshness,
  attestationMetadata,
} from "../../src/okf/trust.js";

describe("trust & freshness", () => {
  it("computes human-reviewed from current human verification", () => {
    const t = computeTrustFreshness(
      {
        generated: { by: "agent/x", at: "2026-06-01T00:00:00Z" },
        verified: { by: "human:reviewer", at: "2026-06-02T00:00:00Z" },
      },
      Date.parse("2026-06-10T00:00:00Z"),
    );
    expect(t.trustTier).toBe("human-reviewed");
  });

  it("drops stale human verification after regenerate", () => {
    const t = computeTrustFreshness({
      generated: { by: "agent/x", at: "2026-06-10T00:00:00Z" },
      verified: { by: "human:reviewer", at: "2026-06-02T00:00:00Z" },
    });
    expect(t.trustTier).toBe("unverified");
  });

  it("marks machine-confirmed for non-human verifiers", () => {
    const t = computeTrustFreshness({
      verified: { by: "process:nightly", at: "2026-06-02T00:00:00Z" },
    });
    expect(t.trustTier).toBe("machine-confirmed");
  });

  it("computes freshness from stale_after", () => {
    const fresh = computeTrustFreshness(
      { stale_after: "2026-12-31" },
      Date.parse("2026-06-01T00:00:00Z"),
    );
    expect(fresh.freshness).toBe("fresh");
    const stale = computeTrustFreshness(
      { stale_after: "2026-06-15T00:00:00Z" },
      Date.parse("2026-06-16T00:00:00Z"),
    );
    expect(stale.freshness).toBe("stale");
    const bad = computeTrustFreshness({ stale_after: "not-a-date" });
    expect(bad.freshness).toBe("malformed");
  });

  it("returns non-executing attestation metadata only", () => {
    const meta = attestationMetadata({
      type: "Attested Computation",
      runtime: "bigquery",
      attester: { resource: "/references/attesters/sql-equality.py" },
    });
    expect(meta?.note).toMatch(/never executes/i);
    expect(meta?.runtime).toBe("bigquery");
  });
});
