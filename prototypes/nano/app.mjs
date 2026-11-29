import { formatRequester, sample } from "./field-assistance.mjs";
import { sampleTextEs } from "./declaration-assistance.mjs";
import { mountNanoToasts } from "./nano-feedback.mjs";
import {
  createAssistanceModel, deviceAvailability, getAssistance, hasCloudConfig, translateWithFirebase,
} from "./firebase-assistance.mjs";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
mountNanoToasts(ui["nano-toasts"]);
const models = new Map();
let config = {};
let available = false;
let busy = false;
const runs = [];

/**
 * Show progress or an actionable error.
 * @param {string} message - Text displayed in the result panel.
 * @param {boolean} error - Whether to show the error style.
 */
function status(message, error = false) {
  ui.status.textContent = message;
  ui.status.classList.toggle("error", error);
}

/** Update the actions when configuration, input, or execution state changes. */
function refreshControls() {
  const empty = !ui["requester-name"].value.trim() || !ui["requester-address"].value.trim();
  ui["run-local"].disabled = busy || empty || !available;
  ui["run-hybrid"].disabled = busy || empty || !hasCloudConfig(config);
  ui["run-cloud"].disabled = busy || !hasCloudConfig(config);
  ui["requester-name"].disabled = busy;
  ui["requester-address"].disabled = busy;
}

/**
 * Format timings, switching from milliseconds to seconds for longer waits.
 * @param {number} elapsed - Elapsed milliseconds.
 * @returns {string} A readable duration.
 */
function duration(elapsed) {
  if (elapsed < 1000) return Math.round(elapsed) + " ms";
  return (elapsed / 1000).toFixed(2) + " s";
}

/**
 * Start a request using only the mode the user selected.
 * @param {"local"|"hybrid"|"cloud"} mode - The explicit action selected by the user.
 */
async function run(mode) {
  if (busy) return;
  const cloudTest = mode === "cloud";
  const cloudFallback = mode === "hybrid";
  busy = true;
  refreshControls();
  ui.result.hidden = true;
  status(cloudTest ? "Checking App Check…" : cloudFallback ? "Starting hybrid inference…" : "Preparing the on-device model…");
  try {
    let result;
    if (cloudTest) {
      // Force a cloud request using only the fictitious source built into the playground.
      result = await translateWithFirebase(sampleTextEs, config, {
        onInference: () => status("Translating sample text with Firebase…"),
      });
      ui["cloud-translation"].textContent = result.translationEn;
    } else {
      // Initialize immediately from the click, while Chrome accepts a user gesture.
      if (!models.has(mode)) models.set(mode, createAssistanceModel({ cloudFallback, config }));
      result = await getAssistance(models.get(mode), {
        onNanoActivity: ({ phase }) => { ui["field-nano-icon"].hidden = phase !== "started"; },
        waitForDevice: !cloudFallback,
        onProgress: progress => {
          if (!cloudFallback && busy) status("Downloading the on-device model… " + Math.round(progress * 100) + "%");
        },
        onInference: () => status("Generating field assistance…"),
      });
      ui.explanation.textContent = result.explanationEs;
      ui.proposed.textContent = formatRequester(ui["requester-name"].value, ui["requester-address"].value);
    }

    // Display the selected result and retain timings for comparing inference modes.
    ui["requester-result"].hidden = cloudTest;
    ui["cloud-result"].hidden = !cloudTest;
    ui.source.textContent = result.source;
    ui.timing.textContent = duration(result.initializationMs) + " setup · " + duration(result.inferenceMs) + " inference";
    runs.push(result.source + " · " + ui.timing.textContent);
    ui.history.replaceChildren(...runs.map(summary => {
      const entry = document.createElement("li");
      entry.textContent = summary;
      return entry;
    }));
    ui["run-history"].hidden = false;
    ui.result.hidden = false;
    status(cloudTest ? "Firebase returned a translation of the sample text." : "Review the proposed text before inserting it into a form.");
  } catch (error) {
    status(error.message || "Inference could not finish.", true);
  } finally {
    busy = false;
    refreshControls();
  }
}

/** Load public client settings and report this browser's model availability. */
async function start() {
  ui["field-label-text"].textContent = sample.fieldLabel;
  ui["field-context"].textContent = sample.fieldContext;
  ui["requester-name"].value = sample.requesterName;
  ui["requester-address"].value = sample.requesterAddress;
  ui["cloud-sample"].textContent = sampleTextEs;

  // A configuration error must not hide the independent local capability check.
  try {
    const response = await fetch("/config.json");
    if (!response.ok) throw new Error("Could not load configuration.");
    config = await response.json();
  } catch {
    ui["cloud-note"].textContent = "The local Firebase configuration could not be read.";
  }
  if (!ui["cloud-note"].textContent) {
    ui["cloud-note"].textContent = hasCloudConfig(config)
      ? "The cloud test sends only the built-in sample text. Hybrid field guidance uses the public field description."
      : "Cloud actions are unavailable until Firebase and App Check are configured.";
  }

  // Enable the local action when Chrome can run or download the model.
  try {
    const readiness = await deviceAvailability();
    available = ["available", "downloadable", "downloading"].includes(readiness);
    status({
      available: "On-device model ready.",
      downloadable: "Chrome can download the on-device model when you run the example.",
      downloading: "Chrome is downloading the on-device model.",
    }[readiness] || "The on-device model is unavailable in this browser.");
  } catch {
    status("Chrome could not check the on-device model.", true);
  }
  refreshControls();
}

// Clear the previous result when any input changes, so a stale proposal cannot be reviewed.
for (const control of [ui["requester-name"], ui["requester-address"]]) {
  control.addEventListener("input", () => {
    ui.result.hidden = true;
    refreshControls();
  });
}

// Cloud processing is requested only by the explicitly labeled button.
ui["run-local"].addEventListener("click", () => run("local"));
ui["run-hybrid"].addEventListener("click", () => run("hybrid"));
ui["run-cloud"].addEventListener("click", () => run("cloud"));
start();
