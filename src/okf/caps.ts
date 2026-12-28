/** Configurable size caps for OKF bundle processing. */

export interface OkfCaps {
  maxFrontmatterBytes: number;
  maxFileBytes: number;
  maxBundleBytes: number;
  maxBundleFiles: number;
}

export const DEFAULT_CAPS: Readonly<OkfCaps> = {
  maxFrontmatterBytes: 64 * 1024,
  maxFileBytes: 1 * 1024 * 1024,
  maxBundleBytes: 256 * 1024 * 1024,
  maxBundleFiles: 10_000,
};

export function capsFromEnv(
  env: Record<string, string | undefined> = processEnv(),
): OkfCaps {
  return {
    maxFrontmatterBytes: readInt(
      env.OKF_MAX_FRONTMATTER_BYTES,
      DEFAULT_CAPS.maxFrontmatterBytes,
    ),
    maxFileBytes: readInt(env.OKF_MAX_FILE_BYTES, DEFAULT_CAPS.maxFileBytes),
    maxBundleBytes: readInt(
      env.OKF_MAX_BUNDLE_BYTES,
      DEFAULT_CAPS.maxBundleBytes,
    ),
    maxBundleFiles: readInt(
      env.OKF_MAX_BUNDLE_FILES,
      DEFAULT_CAPS.maxBundleFiles,
    ),
  };
}

function readInt(raw: string | undefined, fallback: number): number {
  if (raw == null || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function processEnv(): Record<string, string | undefined> {
  try {
    return typeof process !== "undefined"
      ? (process.env as Record<string, string | undefined>)
      : {};
  } catch {
    return {};
  }
}

export function bundleCapWarning(
  kind: "bytes" | "files",
  caps: OkfCaps,
): string {
  if (kind === "bytes") {
    return `OKF_MAX_BUNDLE_BYTES (${caps.maxBundleBytes}) tripped mid-reindex; bundle marked degraded`;
  }
  return `OKF_MAX_BUNDLE_FILES (${caps.maxBundleFiles}) tripped mid-reindex; bundle marked degraded`;
}
