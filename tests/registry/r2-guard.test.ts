import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { R2BundleStore } from "../../src/store/r2.js";
import { BundleIdError } from "../../src/registry/ids.js";

class FakeR2Bucket {
  readonly objects = new Map<string, { body: Uint8Array; etag: string }>();

  async head(key: string) {
    const o = this.objects.get(key);
    if (!o) return null;
    return {
      key,
      size: o.body.byteLength,
      etag: o.etag,
      httpEtag: `"${o.etag}"`,
      uploaded: new Date(),
      arrayBuffer: async () => o.body.slice().buffer,
    };
  }
  async get(key: string) {
    return this.head(key);
  }
  async put(key: string, value: Uint8Array | string) {
    const body =
      typeof value === "string" ? new TextEncoder().encode(value) : value;
    const etag = createHash("md5").update(body).digest("hex");
    this.objects.set(key, { body, etag });
    return this.head(key);
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  async list() {
    return { objects: [], truncated: false };
  }
}

describe("R2BundleStore guardBundleId", () => {
  const store = new R2BundleStore({
    bucket: new FakeR2Bucket() as unknown as R2Bucket,
  });

  const bad = ["../x", "UPPER", "", "a/b", "has space"];

  it("guards every method that interpolates bundleId", async () => {
    for (const id of bad) {
      await expect(store.listFiles(id)).rejects.toBeInstanceOf(BundleIdError);
      await expect(store.headFile(id, "a.md")).rejects.toBeInstanceOf(
        BundleIdError,
      );
      await expect(store.getFile(id, "a.md")).rejects.toBeInstanceOf(
        BundleIdError,
      );
      await expect(
        store.putFile(id, "a.md", new Uint8Array([1])),
      ).rejects.toBeInstanceOf(BundleIdError);
      await expect(store.deleteFile(id, "a.md")).rejects.toBeInstanceOf(
        BundleIdError,
      );
      await expect(store.openProposal(id)).rejects.toBeInstanceOf(BundleIdError);
      await expect(store.listProposals(id)).rejects.toBeInstanceOf(
        BundleIdError,
      );
      await expect(store.openProposalById(id, "prop_x")).rejects.toBeInstanceOf(
        BundleIdError,
      );
      await expect(store.deleteProposal(id, "prop_x")).rejects.toBeInstanceOf(
        BundleIdError,
      );
      await expect(
        store.putFeedback(id, {
          id: "fb_x",
          bundle: id,
          kind: "other",
          summary: "s",
          status: "open",
          submitted_by: "u",
          created_at: new Date().toISOString(),
        }),
      ).rejects.toBeInstanceOf(BundleIdError);
      await expect(store.getFeedback(id, "fb_x")).rejects.toBeInstanceOf(
        BundleIdError,
      );
      await expect(store.listFeedback(id)).rejects.toBeInstanceOf(BundleIdError);
    }
  });

  it("accepts valid ids", async () => {
    await store.putFile("finance", "index.md", new TextEncoder().encode("# hi"));
    const f = await store.getFile("finance", "index.md");
    expect(f?.text).toContain("# hi");
  });
});
