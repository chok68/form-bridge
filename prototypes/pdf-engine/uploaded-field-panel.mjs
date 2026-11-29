import { loadCloudConfig } from "./declaration-panel.mjs";

/**
 * Request concise field guidance from Nano or from Firebase after an explicit click.
 * @param {Record<string, HTMLElement>} ui - Viewer controls indexed by ID.
 * @param {object} copy - The viewer locale and message functions.
 * @param {function(object,object=):void} onGuidance - Refresh the viewer with any inferred titles.
 * @param {function():Promise<object>} loadSdk - Lazily load the browser inference module.
 * @param {function(object[],object):void} onNanoActivity - Mark the widget receiving an explanation.
 * @param {function():Promise<object>} loadConfig - Load the viewer's public Firebase settings.
 * @returns {object} Field selection and cached Spanish guidance.
 */
export function createUploadedFieldPanel(ui, copy, onGuidance, loadSdk = () => import("../nano-assistance.mjs"), onNanoActivity = () => {}, loadConfig = loadCloudConfig) {
  const button = ui["explain-field"];
  const status = ui["uploaded-field-status"];
  const { message } = copy;
  const guidance = new WeakMap();
  const summaries = new WeakMap();
  const notes = new WeakMap();
  let sdk;
  const preparation = new Map();
  const readiness = new Map();
  const pending = new WeakSet();
  const localFailed = new WeakSet();
  let cloudConfig;
  let selectedField;
  let selectedLabel;
  let selectedContext;

  /** Choose visual identification only when a readable label is missing. */
  function mode() {
    if (selectedLabel) return "text";
    if (selectedContext?.capture) return "image";
  }

  /** @returns {boolean} Whether Nano can handle the focused widget's input. */
  function canUseNano() {
    return !localFailed.has(selectedField) && ["available", "downloadable", "downloading"].includes(readiness.get(mode()));
  }

  /** @returns {boolean} Whether this label can be processed by the configured cloud model. */
  function canUseCloud() {
    return Boolean(cloudConfig && selectedContext?.cloudLabel && !canUseNano());
  }

  /** Explain availability without hiding the selected field's action. */
  function refresh() {
    const saved = guidance.has(selectedField);
    const input = mode();
    const ready = readiness.get(input);
    const cloud = canUseCloud();
    button.disabled = pending.has(selectedField) || (!cloud && !canUseNano());
    message(button, cloud ? "Explain with Firebase" : saved ? "Regenerate explanation" : input === "image"
      ? "Identify this field now" : "Explain this field in Spanish");
    const note = notes.get(selectedField);
    if (!selectedField) message(status, selectedContext?.unavailable ?? "Select a field to request an explanation.");
    else if (note) message(status, ...note);
    else if (cloud) message(status, selectedContext.cloudSource
      ? "Firebase receives only the label and public instructions of this sample."
      : "Firebase receives only the field label.");
    else if (!input) message(status, "This field could not be located on the page.");
    else if (ready === undefined) message(status, "Checking for on-device guidance…");
    else if (ready === "downloadable" || ready === "downloading") message(status, "Use the button to prepare the local model.");
    else if (ready !== "available") message(status, input === "image"
      ? "Identifying this field needs an on-device model that accepts images."
      : "AI explanations are unavailable in this browser.");
    else message(status, "");
  }

  /** @param {string} input - Check availability for text or images before analysis. */
  async function prepare(input) {
    try {
      sdk = await loadSdk();
      // A cloud configuration is useful for printed labels only. Image crops stay local.
      const [ready, config] = await Promise.all([
        Promise.resolve().then(() => input === "image" ? sdk.pageNamingAvailability() : sdk.deviceAvailability()).catch(() => "unavailable"),
        input === "text" ? loadConfig().catch(() => ({})) : {},
      ]);
      if (sdk.hasCloudConfig?.(config)) cloudConfig = config;
      readiness.set(input, ready);
    } catch {
      readiness.set(input, "unavailable");
    }
    refresh();
  }

  /**
   * Store a status against the originating widget, even if the user navigates away.
   * @param {object} field - The widget that started the request.
   * @param {string} key - The status message.
   * @param {...(number|string)} values - Optional message parameters.
   */
  function updateStatus(field, key, ...values) {
    notes.set(field, [key, ...values]);
    if (selectedField === field) refresh();
  }

  /**
   * Request an explanation for the selected widget and discard stale results.
   */
  async function explain() {
    const cloud = canUseCloud();
    if (button.disabled || (!cloud && !canUseNano())) return;
    const field = selectedField;
    const label = selectedLabel;
    const context = selectedContext;
    const input = mode();
    pending.add(field);
    const isCurrent = () => selectedField === field;
    updateStatus(field, cloud ? "Checking App Check…" : "The selected field is next in the queue.");
    try {
      const events = {
        isCurrent,
        onProgress: fraction => updateStatus(field, "Downloading the model… {0}%", Math.round(fraction * 100)),
        onInference() {
          if (!cloud) readiness.set(input, "available");
          updateStatus(field, input === "image" ? "Identifying the selected field…" : "Generating Spanish guidance…");
        },
        onNanoActivity: detail => onNanoActivity([field], detail),
      };
      const crop = input === "image" && context.capture();
      const analysis = crop && await sdk.explainFieldCrop(crop.target, crop.snapshot, events, context.source);
      const result = cloud
        ? await sdk.explainFieldLabelWithFirebase(context.cloudLabel, cloudConfig, events, context.cloudSource)
        : input === "image" ? analysis?.guidance : await sdk.explainFieldLabel(label, events, context?.source);
      if (!isCurrent()) {
        notes.delete(field);
        return;
      }
      if (result) {
        guidance.set(field, result);
        if (result[2] && context?.form && !summaries.has(context.form)) summaries.set(context.form, result[2]);
        notes.set(field, [cloud ? "Explanation generated with Firebase." : "Explanation generated on this device."]);
        onGuidance(field, analysis?.titles);
      } else {
        if (!cloud && cloudConfig && context?.cloudLabel) localFailed.add(field);
        updateStatus(field, localFailed.has(field) && !cloud ? "You can try the explanation with Firebase."
          : input === "image" ? "Nano could not link the available text to this box." : "The AI could not explain this field.");
      }
    } catch {
      if (isCurrent()) {
        if (!cloud && cloudConfig && context?.cloudLabel) localFailed.add(field);
        updateStatus(field, cloud ? "Firebase could not explain this field. Try again." : localFailed.has(field)
          ? "You can try the explanation with Firebase." : "Could not complete on-device assistance. Try again.");
      } else {
        notes.delete(field);
      }
    } finally {
      pending.delete(field);
      refresh();
    }
  }
  button.addEventListener("click", explain);

  /**
   * Target the helper at the selected field, even if its source label is still missing.
   * @param {object|undefined} field - The active widget.
   * @param {string|undefined} label - Its readable metadata label, if present.
   * @param {object|undefined} context - Form identity and printed excerpts for this widget.
   */
  function select(field, label, context) {
    selectedField = field;
    selectedLabel = label;
    selectedContext = context;
    const input = mode();
    if (input && !preparation.has(input)) preparation.set(input, prepare(input));
    refresh();
  }

  return { select, isAnalyzing: field => pending.has(field), guidanceFor: field => guidance.get(field),
    summaryFor: form => summaries.get(form) };
}
