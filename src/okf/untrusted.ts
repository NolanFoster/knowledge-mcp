/** Explicit untrusted-content delimiters for concept bodies returned to LLMs. */

export const UNTRUSTED_START = "<<<OKF_UNTRUSTED_CONTENT>>>";
export const UNTRUSTED_END = "<<<END_OKF_UNTRUSTED_CONTENT>>>";

export function wrapUntrusted(content: string): string {
  return `${UNTRUSTED_START}\n${content}\n${UNTRUSTED_END}`;
}
