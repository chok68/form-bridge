import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * Bundle one browser entry with the local Firebase SDK.
 * @param {string} entry - The entry filename within the Nano prototype.
 * @returns {Promise<Uint8Array>} The browser ESM bundle.
 */
export async function bundleBrowser(entry) {
  // Resolve dependencies from the Nano installation and keep the bundle in memory.
  const bundle = await build({
    absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  return bundle.outputFiles[0].contents;
}
