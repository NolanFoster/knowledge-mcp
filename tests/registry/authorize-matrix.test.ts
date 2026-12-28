import { describe, expect, it } from "vitest";
import {
  authorizeBundle,
  type AuthorizeBundleFlags,
} from "../../src/auth/bundle-authorize.js";
import type { Principal } from "../../src/auth/authorize.js";
import type {
  BundleAction,
  BundleRow,
  MemberRole,
} from "../../src/registry/types.js";

const flags: AuthorizeBundleFlags = {
  publicAnonymousRead: false,
  adminPrivateRead: false,
};

function oauth(scopes: string[], sub = "user-1"): Principal {
  return { sub, scopes: new Set(scopes), authMode: "oauth" };
}

function gateway(scopes: string[] = ["okf:read"]): Principal {
  return { sub: "gateway", scopes: new Set(scopes), authMode: "token" };
}

function anon(scopes: string[] = ["okf:read"]): Principal {
  return { sub: "anonymous", scopes: new Set(scopes), authMode: "anonymous" };
}

function row(
  partial: Partial<BundleRow> & Pick<BundleRow, "id" | "visibility">,
): BundleRow {
  return {
    slug: partial.visibility === "private" ? null : partial.id,
    owner_sub: partial.visibility === "private" ? "owner-1" : null,
    title: null,
    description: null,
    required_scope: partial.visibility === "shared" ? "okf:read" : null,
    legacy_write: 0,
    direct_write: 0,
    status: "active",
    generation: 1,
    index_status: null,
    index_revision: null,
    index_generation: null,
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
    purge_after: null,
    ...partial,
  };
}

const ACTIONS: BundleAction[] = [
  "read",
  "audit",
  "feedback",
  "propose",
  "drafts_read",
  "feedback_review",
  "write",
  "manage",
  "delete",
  "reindex",
];

describe("authorizeBundle matrix", () => {
  it("missing / non-active rows are deny_hidden", () => {
    for (const status of ["provisioning", "deleting", "deleted"] as const) {
      const r = row({ id: "b1", visibility: "public", status });
      expect(authorizeBundle(oauth(["okf:read"]), r, null, "read", flags)).toBe(
        "deny_hidden",
      );
    }
    expect(
      authorizeBundle(oauth(["okf:read"]), null, null, "read", flags),
    ).toBe("deny_hidden");
  });

  it("suspended is hidden except admin manage/delete/reindex", () => {
    const r = row({ id: "b1", visibility: "public", status: "suspended" });
    expect(authorizeBundle(oauth(["okf:read"]), r, null, "read", flags)).toBe(
      "deny_hidden",
    );
    expect(
      authorizeBundle(oauth(["okf:admin"]), r, null, "manage", flags),
    ).toBe("allow");
    expect(
      authorizeBundle(oauth(["okf:admin"]), r, null, "delete", flags),
    ).toBe("allow");
  });

  it("private: non-member is deny_hidden; member uses role table", () => {
    const r = row({
      id: "pb-1",
      visibility: "private",
      owner_sub: "owner-1",
    });
    expect(authorizeBundle(oauth(["okf:read"]), r, null, "read", flags)).toBe(
      "deny_hidden",
    );
    expect(
      authorizeBundle(oauth(["okf:admin"]), r, null, "read", flags),
    ).toBe("deny_hidden"); // adminPrivateRead false
    expect(
      authorizeBundle(
        oauth(["okf:admin"]),
        r,
        null,
        "read",
        { ...flags, adminPrivateRead: true },
      ),
    ).toBe("allow");

    const owner = oauth(["mcp:okf"], "owner-1");
    for (const action of ACTIONS) {
      const d = authorizeBundle(owner, r, null, action, flags);
      // owner effective role
      if (action === "reindex") {
        // reindex not in owner role table — private uses roleAllows only
        expect(d).toBe("deny_visible");
      } else {
        expect(d).toBe("allow");
      }
    }

    expect(
      authorizeBundle(oauth(["mcp:okf"]), r, "reader", "read", flags),
    ).toBe("allow");
    expect(
      authorizeBundle(oauth(["mcp:okf"]), r, "reader", "write", flags),
    ).toBe("deny_visible");
    expect(
      authorizeBundle(oauth(["mcp:okf"]), r, "contributor", "propose", flags),
    ).toBe("allow");
    expect(
      authorizeBundle(oauth(["mcp:okf"]), r, "contributor", "write", flags),
    ).toBe("deny_visible");
    expect(
      authorizeBundle(oauth(["mcp:okf"]), r, "editor", "write", flags),
    ).toBe("allow");
    expect(
      authorizeBundle(oauth(["mcp:okf"]), r, "editor", "manage", flags),
    ).toBe("deny_visible");
  });

  it("private: the owner's token scopes cap the owner role", () => {
    const r = row({ id: "pb-1", visibility: "private", owner_sub: "owner-1" });
    const allowed = (scopes: string[]) =>
      ACTIONS.filter(
        (a) => authorizeBundle(oauth(scopes, "owner-1"), r, null, a, flags) === "allow",
      );
    const reads = ["read", "audit", "drafts_read", "feedback_review"];
    expect(allowed(["okf:read"]).sort()).toEqual([...reads].sort());
    expect(allowed(["okf:read", "okf:feedback"]).sort()).toEqual(
      [...reads, "feedback"].sort(),
    );
    expect(allowed(["okf:write"])).toEqual(ACTIONS.filter((a) => a !== "reindex"));
    expect(allowed([])).toEqual([]);
  });

  it("public: base read; feedback needs account; write needs elevated", () => {
    const r = row({ id: "docs", visibility: "public" });
    expect(authorizeBundle(oauth(["okf:read"]), r, null, "read", flags)).toBe(
      "allow",
    );
    expect(authorizeBundle(anon(), r, null, "read", flags)).toBe("deny_hidden");
    expect(
      authorizeBundle(anon(), r, null, "read", {
        ...flags,
        publicAnonymousRead: true,
      }),
    ).toBe("allow");

    expect(
      authorizeBundle(oauth(["okf:read"]), r, null, "feedback", flags),
    ).toBe("deny_visible");
    expect(
      authorizeBundle(oauth(["okf:feedback", "okf:read"]), r, null, "feedback", flags),
    ).toBe("allow");
    expect(
      authorizeBundle(oauth(["okf:read"]), r, null, "write", flags),
    ).toBe("deny_visible");
    expect(
      authorizeBundle(oauth(["okf:catalog:write"]), r, null, "write", flags),
    ).toBe("allow");
    expect(
      authorizeBundle(oauth(["okf:write"]), r, null, "write", flags),
    ).toBe("deny_visible");
    // legacy_write widens okf:write
    const legacy = row({ id: "docs", visibility: "public", legacy_write: 1 });
    expect(
      authorizeBundle(oauth(["okf:write"]), legacy, null, "write", flags),
    ).toBe("allow");

    // public contributor can propose, but not through a read-only token
    expect(
      authorizeBundle(oauth(["okf:write"]), r, "contributor", "propose", flags),
    ).toBe("allow");
    expect(
      authorizeBundle(oauth(["okf:read"]), r, "contributor", "propose", flags),
    ).toBe("deny_visible");
  });

  it("shared: entitled_read; mcp:all satisfies mcp:okf required_scope", () => {
    const r = row({
      id: "finance",
      visibility: "shared",
      required_scope: "okf:read",
      legacy_write: 1,
    });
    expect(authorizeBundle(oauth(["okf:read"]), r, null, "read", flags)).toBe(
      "allow",
    );
    expect(authorizeBundle(gateway(), r, null, "read", flags)).toBe("allow");
    expect(
      authorizeBundle(oauth(["okf:feedback"]), r, null, "read", flags),
    ).toBe("deny_hidden");

    const mcpOkf = row({
      id: "finance",
      visibility: "shared",
      required_scope: "mcp:okf",
    });
    expect(
      authorizeBundle(oauth(["mcp:all"]), mcpOkf, null, "read", flags),
    ).toBe("allow");

    // gateway cannot submit feedback
    expect(authorizeBundle(gateway(["okf:read"]), r, null, "feedback", flags)).toBe(
      "deny_visible",
    );
  });

  it("non-account never writes or submits feedback", () => {
    const r = row({
      id: "finance",
      visibility: "shared",
      required_scope: "okf:read",
      legacy_write: 1,
    });
    expect(authorizeBundle(gateway(["okf:write"]), r, null, "write", flags)).toBe(
      "deny_visible",
    );
    expect(
      authorizeBundle(gateway(["okf:write"]), r, null, "feedback", flags),
    ).toBe("deny_visible");
  });

  it("per-bundle scopes grant catalog access with implication", () => {
    const r = row({ id: "docs", visibility: "public" });
    const p = oauth(["okf:bundle:docs:write"]);
    // no base read — cannot read public without base read / admin / member
    expect(authorizeBundle(p, r, null, "read", flags)).toBe("deny_hidden");

    const p2 = oauth(["okf:read", "okf:bundle:docs:propose"]);
    expect(authorizeBundle(p2, r, null, "propose", flags)).toBe("allow");
    expect(authorizeBundle(p2, r, null, "write", flags)).toBe("deny_visible");
    expect(authorizeBundle(p2, r, null, "feedback", flags)).toBe("deny_visible");

    const p3 = oauth(["okf:read", "okf:bundle:docs:write"]);
    expect(authorizeBundle(p3, r, null, "feedback", flags)).toBe("allow");
    expect(authorizeBundle(p3, r, null, "write", flags)).toBe("allow");
  });
});

describe("leakage parity", () => {
  const hiddenCases: Array<{
    name: string;
    row: BundleRow | null;
    role: MemberRole | null;
    principal: Principal;
  }> = [
    {
      name: "unknown",
      row: null,
      role: null,
      principal: oauth(["okf:read"]),
    },
    {
      name: "private no access",
      row: row({ id: "pb-x", visibility: "private", owner_sub: "other" }),
      role: null,
      principal: oauth(["okf:read"]),
    },
    {
      name: "shared unentitled",
      row: row({
        id: "secret",
        visibility: "shared",
        required_scope: "okf:special",
      }),
      role: null,
      principal: oauth(["okf:read"]),
    },
    {
      name: "provisioning",
      row: row({ id: "docs", visibility: "public", status: "provisioning" }),
      role: null,
      principal: oauth(["okf:read"]),
    },
  ];

  it("all hidden denials are deny_hidden", () => {
    for (const c of hiddenCases) {
      expect(
        authorizeBundle(c.principal, c.row, c.role, "read", flags),
        c.name,
      ).toBe("deny_hidden");
    }
  });
});
