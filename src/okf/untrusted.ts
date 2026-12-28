/** Explicit untrusted-content delimiters for concept bodies returned to LLMs. */

export const UNTRUSTED_START = "<<<OKF_UNTRUSTED_CONTENT>>>";
export const UNTRUSTED_END = "<<<END_OKF_UNTRUSTED_CONTENT>>>";

export function wrapUntrusted(content: string): string {
  return `${UNTRUSTED_START}\n${content}\n${UNTRUSTED_END}`;
}

/** Undo wrapUntrusted for output that is shown to a person rather than a model. */
export function unwrapUntrusted(wrapped: string): string {
  const start = `${UNTRUSTED_START}\n`;
  const end = `\n${UNTRUSTED_END}`;
  return wrapped.startsWith(start) && wrapped.endsWith(end)
    ? wrapped.slice(start.length, -end.length)
    : wrapped;
}
