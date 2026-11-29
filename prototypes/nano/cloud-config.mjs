import { readFile } from "node:fs/promises";

/**
 * Read browser Firebase settings from the host environment or the local config file.
 * @returns {Promise<object>} Public configuration, or an empty object in local-only mode.
 */
export async function readCloudConfig() {
  try {
    // Keep debug token values and any other local settings out of the browser response.
    const source = process.env.FORM_BRIDGE_FIREBASE_CONFIG
      ?? await readFile(new URL("./firebase.local.json", import.meta.url), "utf8");
    const config = JSON.parse(source);
    const { apiKey, appId, projectId } = config.firebase ?? {};
    return {
      firebase: { apiKey, appId, projectId },
      appCheckSiteKey: config.appCheckSiteKey,
      enableAppCheckDebug: config.enableAppCheckDebug === true,
      cloudModel: config.cloudModel,
    };
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
}
