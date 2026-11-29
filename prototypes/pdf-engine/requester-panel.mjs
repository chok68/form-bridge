import { formatRequester, sample } from "../nano/field-assistance.mjs";
import { createCopy } from "./localization.mjs";

/**
 * Connect the W-9S requester's controls to the local model and PDF editor.
 * @param {Record<string, HTMLElement>} ui - Controls indexed by ID.
 * @param {function():Promise<object>} loadSdk - Load the browser inference module.
 * @param {object} copy - Viewer locale and message functions.
 * @param {function(object[],object):void} onNanoActivity - Mark the requester widget during local inference.
 * @returns {{select:function(object|undefined):void, canApply:function():boolean}} Panel actions.
 */
export function createRequesterPanel(ui, loadSdk = () => import("../nano-assistance.mjs"), copy = createCopy(), onNanoActivity = () => {}) {
  const { message } = copy;
  const panel = ui["requester-panel"];
  const name = ui["requester-name"];
  const address = ui["requester-address"];
  const explanation = ui["requester-explanation"];
  const correct = ui["requester-correct"];
  const explain = ui["requester-explain"];
  const suggestion = ui["address-suggestion"];
  const candidate = ui["address-candidate"];
  const note = ui["address-note"];
  const accept = ui["address-accept"];
  const modelStatus = ui["requester-model-status"];
  const explanationStatus = ui["requester-explanation-status"];
  let sdk;
  let preparation;
  let ready = false;
  let running = false;
  let addressVersion = 0;
  let selectedField;
  const drafts = new WeakMap();

  /** Enable model actions when Chrome is ready and the address is available. */
  function refreshActions() {
    explain.disabled = !ready || running;
    correct.disabled = explain.disabled || !address.value.trim();
  }

  /** Check Chrome before the click that starts model initialization. */
  async function prepare() {
    try {
      sdk = await loadSdk();
      const readiness = await sdk.deviceAvailability();
      ready = ["available", "downloadable", "downloading"].includes(readiness);
      const readinessMessage = {
        available: "On-device assistance is ready.",
        downloadable: "Chrome may download the model on the first request.",
        downloading: "Chrome is downloading the on-device model.",
      }[readiness] || "On-device assistance is unavailable in this browser.";
      message(modelStatus, readinessMessage);
      refreshActions();
    } catch {
      message(modelStatus, "On-device assistance could not be loaded.");
    }
  }

  /**
   * Explain the field or suggest an address edit from an explicit click.
   * @param {boolean} correctAddress - Whether the request contains the entered address.
   */
  async function runModel(correctAddress) {
    if (running || (correctAddress ? correct.disabled : explain.disabled)) return;
    const original = address.value.trim();
    const field = selectedField;
    const version = addressVersion;
    const feedback = correctAddress ? modelStatus : explanationStatus;
    running = true;
    refreshActions();
    if (correctAddress) suggestion.hidden = true;
    else explanation.hidden = true;
    message(feedback, "Preparing the on-device model…");
    try {
      // Start from the click, while Chrome accepts user activation.
      const events = {
        waitForDevice: true,
        onProgress: progress => {
          message(feedback, "Downloading the model… {0}%", Math.round(progress * 100));
        },
        onInference: () => {
          message(feedback, correctAddress ? "Reviewing the address…" : "Generating Spanish guidance…");
        },
        onNanoActivity: detail => onNanoActivity([field], detail),
      };
      const result = correctAddress
        ? await sdk.getAddressSuggestion(original, events)
        : await sdk.getAssistance(sdk.createAssistanceModel({ cloudFallback: false }), events);
      message(feedback, result.source + " · {0} s", (result.inferenceMs / 1000).toFixed(2));
      if (correctAddress) {
        // Discard proposals for an older draft or a previous document selection.
        if (version !== addressVersion) return;
        const unchanged = result.suggestedAddress === original;
        if (unchanged && !result.noteEs) {
          message(modelStatus, "No changes suggested.");
          return;
        }
        candidate.textContent = result.suggestedAddress;
        note.textContent = result.noteEs;
        note.hidden = !result.noteEs;
        accept.hidden = unchanged;
        suggestion.hidden = false;
      } else {
        explanation.textContent = result.explanationEs;
        explanation.hidden = false;
      }
    } catch {
      message(feedback, "Could not complete on-device assistance. Try again.");
    } finally {
      running = false;
      refreshActions();
    }
  }

  /** Update the editable preview that Apply answer will write to the PDF. */
  function syncAnswer() {
    const complete = name.value.trim() && address.value.trim();
    ui.answer.value = complete ? formatRequester(name.value, address.value) : "";
    message(ui["field-status"], "");
    ui.answer.dispatchEvent(new Event("draftchange"));
  }

  /** Refresh the preview and discard any suggestion based on a previous address. */
  function addressChanged() {
    addressVersion++;
    suggestion.hidden = true;
    syncAnswer();
    refreshActions();
  }

  // Keep the review optional and apply only the editable PDF field value.
  name.addEventListener("input", syncAnswer);
  address.addEventListener("input", addressChanged);
  ui["requester-example"].addEventListener("click", () => {
    name.value = sample.requesterName;
    address.value = sample.requesterAddress;
    addressChanged();
  });
  explain.addEventListener("click", () => runModel(false));
  correct.addEventListener("click", () => runModel(true));
  accept.addEventListener("click", () => {
    if (suggestion.hidden || accept.hidden) return;
    address.value = candidate.textContent;
    addressChanged();
    address.focus();
  });

  /**
   * Show the structured requester editor and restore details when revisited.
   * @param {object|undefined} field - Requester field when it is selected.
   */
  function select(field) {
    if (selectedField === field) return;
    if (selectedField) drafts.set(selectedField, { name: name.value, address: address.value });
    selectedField = field;
    panel.hidden = !field;

    // Restore details without replacing an independently edited PDF value.
    const draft = field && drafts.get(field);
    name.value = draft?.name ?? "";
    address.value = draft?.address ?? "";
    addressVersion++;
    suggestion.hidden = true;
    refreshActions();
    if (field) preparation ??= prepare();
  }

  /**
   * Prevent an unfinished requester draft from applying as an empty value.
   * @returns {boolean} Whether the current editable preview can be applied.
   */
  function canApply() {
    if (panel.hidden || ui.answer.value.trim() || (!name.value.trim() && !address.value.trim())) return true;
    message(ui["field-status"], "Enter both the requester name and mailing address before applying.");
    return false;
  }

  return { select, canApply };
}
