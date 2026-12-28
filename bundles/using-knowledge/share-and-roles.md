---
type: Playbook
title: Share and roles
description: "How to create a bundle, share it with someone, choose their role, remove access, or delete it."
tags: [share, access, roles, private, delete]
generated: { by: "claude-code/claude-opus-5-6", at: "2026-12-28T03:01:55Z" }
sources:
  - id: authz
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/auth/bundle-authorize.ts
    title: knowledge-mcp access rules
  - id: lifecycle
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/src/registry/lifecycle.ts
    title: knowledge-mcp bundle management
  - id: readme
    resource: https://github.com/NolanFoster/knowledge-mcp/blob/main/README.md
    title: knowledge-mcp README
---

# Kinds of bundle

- **Private**: made with `create_bundle`. Only you and the people you add can see it.
- **Shared or public**: catalog bundles, made by the server's operator. Everyone with the right access can read them. A private bundle cannot be turned into one.

# Roles

| Role | Can do |
| --- | --- |
| reader | Search and read |
| contributor | Also send feedback, stage drafts and see their own drafts |
| editor | Also see every draft, apply drafts, edit directly, handle feedback and list members |
| owner | Also rename, share, remove people and delete |

Give the lowest role that does the job. An app's own permissions still apply: an owner who connected it with read access only cannot write through it.

# Share

1. Confirm with the user who gets access and which role. They will see every entry in the bundle, so split off anything they should not see.
2. `share_bundle` with `bundle`, `sub` and `role`. Call it again to change a role.

`sub` is the person's account ID on this server, not their email or name. A wrong ID is accepted without an error, so never guess. If the server signs people in with cloudflare-otp-auth-worker, the ID is the SHA-256 hex digest of their email address in lowercase:

```sh
printf '%s' 'person@example.com' | shasum -a 256
```

Otherwise ask the operator. The person must also be allowed to sign in to the server.

# Remove or delete

- `revoke_bundle_access` takes effect on that person's next request. It cannot undo what they already read.
- `delete_bundle` removes the bundle for everyone, and no tool brings it back. `confirm` must be the bundle id. Ask the user first.
