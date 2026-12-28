# Non-executing attester asset referenced by Attested Computation metadata.
# knowledge-mcp never runs this file.
def attest(receipt: dict, expected_sql: str) -> dict:
    ok = receipt.get("compiled_sql") == expected_sql
    return {"ok": ok, "reason": None if ok else "compiled sql mismatch"}
