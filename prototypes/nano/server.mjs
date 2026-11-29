import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { bundleBrowser } from "./bundle.mjs";
import { readCloudConfig } from "./cloud-config.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));
const feedback = await readFile(new URL("./nano-feedback.css", import.meta.url));

// Bundle the SDK locally so the on-device test does not depend on a CDN.
const script = await bundleBrowser("app.mjs");

/**
 * Serve the sandbox app and its manually supplied Firebase client settings.
 * @param {import("node:http").IncomingMessage} request - The HTTP request.
 * @param {import("node:http").ServerResponse} response - The HTTP response.
 */
async function serve(request, response) {
  const path = new URL(request.url, "http://localhost").pathname;
  if (request.method !== "GET") {
    response.writeHead(405).end();
    return;
  }

  // Serve a fixed set of resources and keep browser configuration out of caches.
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (path === "/") response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
  else if (path === "/app.js") response.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" }).end(script);
  else if (path === "/nano-feedback.css") response.writeHead(200, { "Content-Type": "text/css; charset=utf-8" }).end(feedback);
  else if (path === "/config.json") {
    try {
      const config = await readCloudConfig();
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(config));
    } catch {
      response.writeHead(500).end("Could not read Firebase configuration.");
    }
  } else response.writeHead(404).end();
}

const port = Number(process.env.FORM_BRIDGE_NANO_PORT || 4174);
createServer(serve).listen(port, "127.0.0.1", () => console.log("Form Bridge Nano: http://127.0.0.1:" + port));
