import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readCloudConfig } from "../nano/cloud-config.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const samples = resolve(root, "../../docs/pdf-samples");
const { version } = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
const appPrefix = "/app/" + version;
const types = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css",
  ".pdf": "application/pdf", ".wasm": "application/wasm", ".gz": "application/gzip" };
let assistanceBundle;

/**
 * Build the browser SDK when the pilot panel first requests it.
 * @returns {Promise<Uint8Array>} A cached browser module.
 */
async function getAssistanceBundle() {
  // Share the build across requests and allow a retry if dependencies are missing.
  assistanceBundle ??= import("../nano/bundle.mjs")
    .then(({ bundleBrowser }) => bundleBrowser("firebase-assistance.mjs"))
    .catch(error => {
      assistanceBundle = undefined;
      throw error;
    });
  return assistanceBundle;
}

/**
 * Map an allowed request path to a local asset.
 * @param {string} path - The URL pathname.
 * @returns {string|undefined} An asset path when permitted.
 */
function assetPath(path) {
  // Only expose the app, its public sample forms, and PDF.js runtime assets.
  if (path === "/") return resolve(root, "index.html");
  if (/^\/(?:viewer\/)?(?:(app|fields|guide|requester-panel|declaration-panel|form-navigation|form-validation|field-guidance|form-context|uploaded-field-panel|localization|mc030-fields|irs1040-fields|page-name-panel|page-ocr)\.mjs|viewer\.css)$/.test(path)) {
    return resolve(root, path.split("/").at(-1));
  }
  if (/^\/nano\/(field-assistance|declaration-assistance|form-review)\.mjs$/.test(path)) return resolve(root, ".." + path);
  if (/^\/nano\/nano-feedback\.(mjs|css)$/.test(path)) return resolve(root, ".." + path);
  if (/^\/ocr\/(?:worker\.min\.js|tesseract\.esm\.min\.js)$/.test(path)) {
    return resolve(root, "node_modules/tesseract.js/dist", path.split("/").at(-1));
  }
  if (/^\/ocr\/core\/tesseract-core(?:-(?:relaxedsimd|simd))?-lstm\.wasm(?:\.js)?$/.test(path)) {
    return resolve(root, "node_modules/tesseract.js-core", path.split("/").at(-1));
  }
  const language = /^\/ocr\/lang\/(eng|spa)\.traineddata\.gz$/.exec(path)?.[1];
  if (language) return resolve(root, "node_modules/@tesseract.js-data", language, "4.0.0_best_int", language + ".traineddata.gz");
  if (/^\/samples\/[\w-]+\.pdf$/.test(path)) return resolve(samples, path.split("/").at(-1));
  if (/^\/pdfjs\/(?:build|standard_fonts|cmaps|wasm)\/[\w.-]+$/.test(path)) {
    return resolve(root, "node_modules/pdfjs-dist", path.slice("/pdfjs/".length));
  }
}

/**
 * Serve a local static asset.
 * @param {import("node:http").IncomingMessage} request - The incoming request.
 * @param {import("node:http").ServerResponse} response - The HTTP response.
 */
export async function serve(request, response) {
  const pathname = new URL(request.url, "http://localhost").pathname;
  const path = pathname.startsWith(appPrefix + "/") ? pathname.slice(appPrefix.length) : pathname;

  // Reload the viewer and its inference modules together when opening a new version.
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (!path.startsWith("/pdfjs/") && !path.startsWith("/samples/") && !path.startsWith("/ocr/")) {
    response.setHeader("Cache-Control", "no-store");
  }
  if (request.method === "GET" && path === "/config.json") {
    try {
      const config = await readCloudConfig();
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(config));
    } catch {
      response.writeHead(500).end("Could not read Firebase configuration.");
    }
    return;
  }
  if (request.method === "GET" && path === "/nano-assistance.mjs") {
    try {
      const bundle = await getAssistanceBundle();
      response.writeHead(200, { "Content-Type": types[".mjs"] }).end(bundle);
    } catch {
      response.writeHead(503).end("Nano assistance is unavailable.");
    }
    return;
  }
  const target = assetPath(path);
  if (request.method !== "GET" || !target) {
    response.writeHead(404).end("Not found");
    return;
  }

  // Return missing assets as clean 404s without exposing filesystem details.
  try {
    const body = path === "/"
      ? (await readFile(target, "utf8")).replaceAll("{{version}}", version)
      : await readFile(target);
    response.writeHead(200, {
      "Content-Type": types[extname(target)] ?? "application/octet-stream",
    }).end(body);
  } catch (error) {
    response.writeHead(error.code === "ENOENT" ? 404 : 500).end("Could not read the asset.");
  }
}

/**
 * Select a private interface for LAN preview instead of listening on every interface.
 * @param {string|undefined} preferred - Preferred address when several interfaces are available.
 * @returns {string} The private IPv4 address to bind.
 */
function findLanHost(preferred) {
  const addresses = new Set(Object.values(networkInterfaces()).flat().filter(interfaceAddress => {
    if (interfaceAddress.family !== "IPv4" || interfaceAddress.internal) return false;
    const [first, second] = interfaceAddress.address.split(".").map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
  }).map(interfaceAddress => interfaceAddress.address));

  // Require an explicit choice when a second local network or VPN is present.
  if (preferred && addresses.has(preferred)) return preferred;
  if (!preferred && addresses.size === 1) return [...addresses][0];
  const choices = [...addresses].join(", ");
  if (!choices) throw new Error("No private IPv4 address is available for LAN preview.");
  throw new Error("Set FORM_BRIDGE_HOST to one of this computer's private addresses: " + choices);
}

/** Start the viewer on loopback unless the command or environment supplies a different address. */
function start() {
  try {
    const host = process.argv.includes("--lan")
      ? findLanHost(process.env.FORM_BRIDGE_HOST)
      : process.env.FORM_BRIDGE_HOST || "127.0.0.1";
    const port = Number(process.env.FORM_BRIDGE_PORT || process.env.PORT || 4173);
    const server = createServer(serve).listen(port, host);
    server.once("listening", () => console.log(`Form Bridge v${version} · http://${host}:${server.address().port}`));
    server.once("error", error => {
      console.error("Could not start Form Bridge:", error.message);
      process.exitCode = 1;
    });
  } catch (error) {
    console.error("Could not start Form Bridge:", error.message);
    process.exitCode = 1;
  }
}

if (import.meta.main) start();
