import { reviewDeclarationNumbers, reviewDeclarationTimes } from "../nano/declaration-assistance.mjs";
import { fieldMeasurementFont, multilineTextFits } from "./fields.mjs";
import { createCopy } from "./localization.mjs";

/**
 * Load the viewer's public Firebase settings without contacting Firebase.
 * @returns {Promise<object>} The configuration supplied by the local server.
 */
export async function loadCloudConfig() {
  const response = await fetch(new URL("../config.json", import.meta.url));
  if (!response.ok) throw new Error("Could not read Firebase configuration.");
  return response.json();
}

/**
 * Connect translation controls to the selected editable multiline PDF field.
 * @param {Record<string, HTMLElement>} ui - Controls indexed by ID.
 * @param {function():Promise<object>} loadSdk - Load the browser inference module.
 * @param {function():Promise<object>} loadConfig - Load public cloud settings.
 * @param {object} copy - Viewer locale and message functions.
 * @param {function(object[],object):void} onNanoActivity - Mark the originating translation widget.
 * @returns {object} Field selection, validation, and Spanish review actions.
 */
export function createDeclarationPanel(ui, loadSdk = () => import("../nano-assistance.mjs"), loadConfig = loadCloudConfig, copy = createCopy(), onNanoActivity = () => {}) {
  const { t, message, messageFor } = copy;
  const panel = ui["declaration-panel"];
  const source = ui["declaration-source"];
  const translate = ui["declaration-translate"];
  const cloud = ui["declaration-cloud"];
  const consent = ui["declaration-consent"];
  const send = ui["declaration-send"];
  const status = ui["declaration-status"];
  const review = ui["declaration-review"];
  const issues = ui["declaration-issues"];
  const fix = ui["declaration-fix"];
  const back = ui["back-translate"];
  const backCloud = ui["back-cloud"];
  const backConsent = ui["back-consent"];
  const backStatus = ui["back-status"];
  let sdk;
  let preparation;
  let availabilityChecked = false;
  let available = false;
  let localFailed = false;
  let localBackFailed = false;
  let cloudConfig;
  let readinessMessage = "Checking for on-device translation…";
  let running = false;
  let selectedField;
  let selection = 0;
  let revision = 0;
  let translated = false;
  let stale = false;
  let correction;
  const drafts = new WeakMap();
  const spanishReadings = new WeakMap();

  /**
   * Read the verification result only if it covers the precise answer being reviewed.
   * @param {object|undefined} field - The PDF widget.
   * @param {string} value - Currently staged or applied text.
   * @returns {string|undefined} Spanish reading of that exact English text.
   */
  function getSpanishReading(field, value) {
    const record = spanishReadings.get(field);
    return record?.value === value ? record?.spanish : undefined;
  }

  /** Keep the Spanish preview and consent controls tied to the current answer. */
  function refreshBackReview() {
    const value = ui.answer.value;
    const visible = copy.language === "es" && selectedField && value.trim();
    ui["spanish-review"].hidden = !visible;
    back.disabled = !visible || !available || running;
    backCloud.hidden = !cloudConfig || (available && !localBackFailed);
    backCloud.disabled = !visible || backCloud.hidden || running;
    if (backCloud.disabled) backConsent.hidden = true;
    const spanish = getSpanishReading(selectedField, value);
    ui["back-result"].hidden = !spanish;
    ui["back-text"].textContent = spanish ?? "";
    if (visible && availabilityChecked && !available && !cloudConfig && !running) {
      message(backStatus, "Spanish reading is unavailable in this browser.");
    }
  }

  /** Offer cloud translation when configured and the local path cannot complete. */
  function refreshTranslate() {
    const empty = !source.value.trim();
    translate.disabled = !available || running || empty;
    cloud.hidden = !cloudConfig || (available && !localFailed);
    cloud.disabled = cloud.hidden || running || empty;
    if (cloud.disabled) consent.hidden = true;
    refreshBackReview();
  }

  /** Check availability before starting a model request from the click. */
  async function prepare() {
    try {
      sdk = await loadSdk();
      const [readiness, config] = await Promise.all([
        sdk.deviceAvailability().catch(() => "unavailable"),
        loadConfig().catch(() => ({})),
      ]);
      available = ["available", "downloadable", "downloading"].includes(readiness);
      if (sdk.hasCloudConfig?.(config)) cloudConfig = config;
      readinessMessage = available
        ? "Translation runs on this device."
        : cloudConfig ? "On-device translation is unavailable. Firebase translation is available."
        : "On-device translation is unavailable. You can enter English text directly.";
    } catch {
      readinessMessage = "On-device translation could not be loaded.";
    }
    availabilityChecked = true;
    message(status, readinessMessage);
    refreshTranslate();
  }

  /**
   * Translate into the PDF's language or read back its current draft in Spanish.
   * @param {boolean} useCloud - Whether the selected text was approved for Firebase.
   * @param {boolean} reverse - Whether to translate the English draft into Spanish.
   */
  async function runTranslation(useCloud, reverse = false) {
    const localButton = reverse ? back : translate;
    const cloudButton = reverse ? backCloud : cloud;
    const approval = reverse ? backConsent : consent;
    if (useCloud ? cloudButton.disabled || approval.hidden : localButton.disabled) return;
    const original = reverse ? ui.answer.value : source.value.trim();
    const field = selectedField;
    const progress = reverse ? backStatus : status;
    const requestedRevision = revision;
    const requestedSelection = selection;
    running = true;
    refreshTranslate();
    message(progress, useCloud ? "Checking App Check…" : "Preparing the on-device model…");
    try {
      // Both modes use the same editor, review checks, and stale-draft guard.
      const events = {
        onNanoActivity: detail => onNanoActivity([field], detail),
        onProgress: fraction => {
          if (requestedRevision === revision) {
            message(progress, "Downloading the model… {0}%", Math.round(fraction * 100));
          }
        },
        onInference: () => {
          if (requestedRevision === revision) {
            message(progress, reverse
              ? useCloud ? "Sending the English draft to Firebase…" : "Translating the English draft into Spanish…"
              : useCloud ? "Translating with Firebase…" : "Translating the field text…");
          }
        },
      };
      const localRequest = reverse ? sdk.reviewDraftOnDevice : sdk.translateDeclaration;
      const cloudRequest = reverse ? sdk.reviewDraftWithFirebase : sdk.translateWithFirebase;
      const result = useCloud ? await cloudRequest(original, cloudConfig, events) : await localRequest(original, events);
      if (requestedSelection !== selection) return;
      if (requestedRevision !== revision || (reverse && original !== ui.answer.value)) {
        message(progress, reverse ? "The draft changed. Review the new draft in Spanish."
          : "The draft changed. Translate again to include your edits.");
        return;
      }

      // A back-translation describes the exact draft without changing the PDF value.
      if (reverse) {
        if (!useCloud) localBackFailed = false;
        const comparison = reviewDeclarationNumbers(original, result.translationEs);
        const times = reviewDeclarationTimes(result.translationEs, original);
        if (comparison.missing.length || comparison.extra.length || comparison.order || times.differences.length) {
          message(progress, "The Spanish reading changed a number or time. Try again.");
          return;
        }
        spanishReadings.set(selectedField, { value: original, spanish: result.translationEs });
        message(progress, result.source + " · {0} s", (result.inferenceMs / 1000).toFixed(2));
        ui.answer.dispatchEvent(new Event("draftchange"));
        return;
      }

      // Stage the English result in the editor. Applying remains a separate action.
      if (!useCloud) localFailed = false;
      translated = true;
      ui.answer.value = result.translationEn;
      stale = false;
      message(ui["field-status"], "Review the English draft before applying.");
      message(backStatus, "");
      message(status, result.source + " · {0} s", (result.inferenceMs / 1000).toFixed(2));
      refreshReview();
      ui.answer.dispatchEvent(new Event("draftchange"));
    } catch (error) {
      if (requestedSelection === selection) {
        if (!useCloud) {
          if (reverse) localBackFailed = true;
          else localFailed = true;
        }
        const appCheckMessage = "App Check could not verify this browser. Check the Firebase configuration.";
        const failure = reverse
          ? !useCloud && cloudConfig ? "On-device review failed. You can review with Firebase." : "Could not review the draft in Spanish."
          : !useCloud && cloudConfig ? "On-device translation failed. You can choose Translate with Firebase." : "Could not translate the field text.";
        message(progress, error.message === appCheckMessage ? appCheckMessage : failure);
      }
    } finally {
      running = false;
      if (requestedSelection !== selection) message(status, readinessMessage);
      refreshTranslate();
    }
  }

  /**
   * Show changes to numerals and time qualifiers next to the editable draft.
   * @param {string} value - The current text to review.
   * @returns {boolean} Whether any differences need attention.
   */
  function refreshReview(value = ui.answer.value) {
    const lines = [];
    correction = undefined;
    if (source.value.trim() && value.trim()) {
      // Report the values on both sides so even a replaced or repeated number is actionable.
      const report = reviewDeclarationNumbers(source.value, value);
      if (report.missing.length) lines.push(t("Missing from the draft · {0}", report.missing.join(" · ")));
      if (report.extra.length) lines.push(t("Added or changed in the draft · {0}", report.extra.join(" · ")));
      if (report.order) {
        lines.push(t("The number order differs."), t("Original · {0}", report.order.expected.join(" · ")),
          t("English draft · {0}", report.order.found.join(" · ")));
      }
      const times = reviewDeclarationTimes(source.value, value);
      for (const { before, after } of times.differences) {
        lines.push(t("Time qualifier differs · {0} → {1}", before, after));
      }
      correction = report.correction ?? times.correction;
    }

    // Highlight the draft and offer a reversible edit only where the match is unambiguous.
    issues.textContent = lines.join("\n");
    review.hidden = !lines.length;
    ui.answer.setAttribute("aria-invalid", String(!review.hidden));
    fix.hidden = !correction;
    if (correction) fix.textContent = t("Replace “{0}” with “{1}”", correction.written, correction.replacement);
    return !review.hidden;
  }

  /** Mark the English draft out of date after a change to the Spanish source. */
  function sourceChanged() {
    consent.hidden = true;
    revision++;
    stale = translated;
    if (stale) message(status, "Spanish text changed. Translate again or edit the English draft.");
    refreshTranslate();
    refreshReview();
  }

  /** Recheck the numbers after a manual edit or an accepted correction. */
  function draftChanged() {
    if (panel.hidden) return;
    revision++;
    if (stale) {
      translated = false;
      message(status, "Review the edited English draft.");
    }
    stale = false;
    message(ui["field-status"], "");
    backConsent.hidden = true;
    message(backStatus, "");
    refreshBackReview();
    refreshReview();
  }

  // A user edit takes precedence over an in-flight model response.
  source.addEventListener("input", sourceChanged);
  ui.answer.addEventListener("input", draftChanged);
  fix.addEventListener("click", () => {
    if (!correction) return;
    // The correction changes one detail, so retain any source-change warning.
    ui.answer.value = correction.draft;
    revision++;
    message(ui["field-status"], "");
    backConsent.hidden = true;
    message(backStatus, "");
    refreshBackReview();
    refreshReview();
    ui.answer.dispatchEvent(new Event("draftchange"));
    ui.answer.focus();
  });
  translate.addEventListener("click", () => runTranslation(false));
  cloud.addEventListener("click", () => {
    if (cloud.disabled) return;
    consent.hidden = false;
    send.focus();
  });
  send.addEventListener("click", () => runTranslation(true));
  ui["declaration-cancel"].addEventListener("click", () => {
    consent.hidden = true;
    cloud.focus();
  });
  back.addEventListener("click", () => runTranslation(false, true));
  backCloud.addEventListener("click", () => {
    if (backCloud.disabled) return;
    backConsent.hidden = false;
    ui["back-send"].focus();
  });
  ui["back-send"].addEventListener("click", () => runTranslation(true, true));
  ui["back-cancel"].addEventListener("click", () => {
    backConsent.hidden = true;
    backCloud.focus();
  });

  /**
   * Reset translation state whenever the selected widget changes.
   * @param {object|undefined} field - The current eligible widget, if any.
   */
  function select(field) {
    if (selectedField === field) return;
    if (selectedField) {
      drafts.set(selectedField, {
        source: source.value, translated, stale,
        status: running ? [readinessMessage] : messageFor(status),
      });
    }
    selectedField = field;
    panel.hidden = !field;

    // Restore a field's source and keep prior requests from applying after navigation.
    const draft = field && drafts.get(field);
    selection++;
    revision++;
    source.value = draft?.source ?? "";
    consent.hidden = true;
    backConsent.hidden = true;
    message(backStatus, "");
    translated = draft?.translated ?? false;
    stale = draft?.stale ?? false;
    message(status, ...(running ? ["Waiting for the previous translation…"] : draft?.status ?? [readinessMessage]));
    refreshTranslate();
    refreshReview(field ? ui.answer.value : "");
    if (field) preparation ??= prepare();
  }

  /** Refresh draft warnings and the Spanish reading after an interface language change. */
  function refreshLocale() {
    refreshBackReview();
    if (selectedField) refreshReview();
  }

  /**
   * Verify the translated draft is current, preserves facts checked here, and fits the widget.
   * @param {object} field - The current PDF widget.
   * @param {string} value - The value displayed in the PDF editor.
   * @returns {boolean} Whether the declaration can be applied.
   */
  function canApply(field, value) {
    if (panel.hidden) return true;
    if (stale) {
      message(ui["field-status"], "Translate the updated Spanish text or edit the English draft before applying.");
      return false;
    }
    if (refreshReview(value)) {
      message(ui["field-status"], "Resolve the differences in the English draft before applying.");
      return false;
    }

    // Leave automatic sizing and manual edits to the existing PDF editor.
    const font = fieldMeasurementFont(field);
    if (!source.value.trim() || !font) return true;
    const context = document.createElement("canvas").getContext("2d");
    context.font = font;
    context.fontKerning = "none";
    if (multilineTextFits(field, value, text => context.measureText(text).width)) return true;
    message(ui["field-status"], "The English draft is too long for this box. Shorten it before applying.");
    return false;
  }

  return { select, canApply, getSpanishReading, refreshLocale };
}
