import { loadCloudConfig } from "./declaration-panel.mjs";
import { reviewRequirements } from "../nano/form-review.mjs";

const dateFormat = /\b(?:D{1,2}|M{1,2}|Y{2,4}|A{2,4})([./-])(?:D{1,2}|M{1,2}|Y{2,4}|A{2,4})\1(?:D{1,2}|M{1,2}|Y{2,4}|A{2,4})\b/giu;
const datePart = /^(.*?[.!?])\s*Enter\s+(\d)\s+digits?\s+(?:(?:for|of)\s+)?(?:the\s+)?(month|day|year)\b/iu;

/**
 * Collect the PDF's own captions and evidence without using AI-generated labels.
 * @param {object} field - The PDF.js widget.
 * @param {string[]} fragments - Printed text matched to the widget.
 * @returns {string[]} Distinct source excerpts in order of relevance.
 */
export function validationEvidence(field, fragments = []) {
  return [...new Set([field.alternativeText, ...fragments].map(text => text?.replace(/\s+/gu, " ").trim()).filter(Boolean))];
}

/**
 * Detect a complete date pattern that the PDF explicitly supplies.
 * @param {object} field - The widget containing any PDF format action.
 * @param {string[]} evidence - Source text matched to this widget.
 * @returns {string[]} Supported patterns, preserving each declared order and separator.
 */
function declaredDateFormats(field, evidence) {
  // Read Adobe's standard format arguments as text. PDF scripts are never evaluated.
  const actions = [...(field.actions?.Format ?? []), ...(field.actions?.Keystroke ?? [])];
  const declared = actions.map(action => /^\s*AFDate_(?:Format|Keystroke)Ex\(\s*["']([^"']+)["']\s*\)\s*;?\s*$/u.exec(action)?.[1]);
  for (const source of [...declared, ...evidence].filter(Boolean)) {
    const formats = new Set();
    for (const [format, separator] of source.matchAll(dateFormat)) {
      const parts = format.toUpperCase().replaceAll("A", "Y").split(separator);
      if (new Set(parts.map(part => part[0])).size === 3 && parts.every(part => part !== "YYY")) formats.add(parts.join(separator));
    }
    if (formats.size) return [...formats];
  }
  return [];
}

/**
 * Check a numeric calendar date without normalizing invalid days into the next month.
 * @param {number} year - The year as written or inferred from a two-digit field.
 * @param {number} month - The month from 1 to 12.
 * @param {number} day - The day of the month.
 * @returns {boolean} Whether the date exists in the Gregorian calendar.
 */
function calendarDate(year, month, day) {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year >= 1 && day >= 1 && day <= days[month - 1];
}

/**
 * Check the value against the declared date order, widths and separator.
 * @param {string} value - The applied field value.
 * @param {string} format - The declared uppercase pattern.
 * @returns {boolean} Whether the value conforms to the pattern and calendar.
 */
function matchesDate(value, format) {
  const separator = format.match(/[./-]/u)[0];
  const parts = format.split(separator);
  const numbers = value.trim().split(separator);
  if (numbers.length !== parts.length) return false;
  if (!parts.every((part, index) => /^\d+$/u.test(numbers[index]) &&
    (part.length === 1 ? numbers[index].length <= 2 : numbers[index].length === part.length))) return false;

  // Treat a two-digit year as a year in 2000–2099 for leap-day validation.
  const values = new Map(parts.map((part, index) => [part[0], Number(numbers[index]) + (part === "YY" ? 2000 : 0)]));
  return calendarDate(values.get("Y"), values.get("M"), values.get("D"));
}

/**
 * Validate applied answers across all editable widgets, grouping repeat appearances of a field.
 * @param {object[]} entries - Navigation records with applied values and widget metadata.
 * @param {Map<object,string[]>} sources - Printed excerpts for each widget.
 * @returns {object[]} Field-specific findings with message keys and optional format values.
 */
export function validateForm(entries, sources) {
  const fields = new Map();
  const findings = [];
  const splitDates = new Map();

  // A repeated field can have several appearances, including alternate checkbox exports.
  for (const entry of entries.filter(item => item.editable)) {
    const key = entry.field.fieldName || entry.field;
    if (!fields.has(key)) fields.set(key, []);
    fields.get(key).push(entry);
  }
  for (const widgets of fields.values()) {
    const entry = widgets.find(widget => widget.filled) ?? widgets[0];
    const field = entry.field;
    const evidence = widgets.flatMap(widget => validationEvidence(widget.field, sources.get(widget.field)));
    const textField = field.fieldType === "Tx" && !field.password;
    const formats = textField ? declaredDateFormats(field, evidence) : [];
    const format = formats.join(" / ");
    const required = widgets.some(widget => widget.field.required ||
      /\(\s*(?:required|obligatori[oa])\s*\)\s*[:.]?\s*$/iu.test(widget.field.alternativeText ?? ""));
    if (!entry.filled && required) {
      findings.push({ entry, key: format ? "Enter the required date in {0} format." : "Complete this required field.", format });
    }
    if (entry.filled && format && typeof entry.saved === "string" && !formats.some(pattern => matchesDate(entry.saved, pattern))) {
      findings.push({ entry, key: "Enter a valid date in {0} format.", format });
    }
    // Group explicitly named month, day, and year boxes without guessing their positions.
    const part = textField && field.alternativeText?.match(datePart);
    if (part) {
      const group = `${entry.page}:${part[1].trim().toLowerCase()}`;
      if (!splitDates.has(group)) splitDates.set(group, []);
      splitDates.get(group).push({ entry, width: Number(part[2]), name: part[3].toLowerCase() });
    }
  }

  // Report incomplete split dates only when the user has started to supply a date.
  for (const parts of splitDates.values()) {
    if (parts.length !== 3 || new Set(parts.map(part => part.name)).size !== 3 || !parts.some(part => part.entry.filled)) continue;
    const invalid = parts.filter(({ entry, width }) => !new RegExp(`^\\d{${width}}$`, "u").test(String(entry.saved ?? "").trim()));
    for (const { entry, width } of invalid) {
      if (!findings.some(finding => finding.entry === entry)) findings.push({ entry, key: "Enter {0} digits for this part of the date.", width });
    }
    if (invalid.length) continue;
    const date = Object.fromEntries(parts.map(({ entry, name, width }) => [name, Number(entry.saved) + (name === "year" && width === 2 ? 2000 : 0)]));
    if (!calendarDate(date.year, date.month, date.day)) findings.push({ entry: parts.find(part => part.name === "day").entry, key: "Check that this calendar date exists." });
  }
  return findings;
}

/**
 * Display PDF rule findings and offer optional AI review for one dialog opening.
 * @param {Record<string,HTMLElement>} ui - Review dialog controls.
 * @param {function(object):void} select - Open the widget associated with a warning.
 * @param {object} copy - Viewer locale and message helpers.
 * @param {function():Promise<Map<object,string[]>>} readSources - Load the current PDF's printed evidence.
 * @param {function():Promise<object>} loadSdk - Load the browser inference module.
 * @param {function():Promise<object>} loadConfig - Load the viewer's public cloud settings.
 * @returns {object} Review lifecycle and export-control methods.
 */
export function createFormValidation(ui, select, copy, readSources,
  loadSdk = () => import("../nano-assistance.mjs"), loadConfig = loadCloudConfig) {
  const { t, message } = copy;
  const button = ui["review-nano"];
  const pdfStatus = ui["validation-status"];
  const nanoStatus = ui["validation-nano-status"];
  const pdfWarnings = ui["validation-warnings"];
  const nanoWarnings = ui["validation-nano-warnings"];
  let review;
  let canDownload = false;

  /** Keep export independent of AI availability and label the action with its actual provider. */
  function renderControls() {
    ui["review-download"].disabled = !canDownload || review?.preparing === true;
    message(button, review?.provider === "Nano" ? "Review answers with Nano on this device"
      : review?.provider === "Firebase" ? "Review answers with Firebase" : "Review answers with AI");
    button.disabled = !review?.provider || review.running;
  }

  /**
   * Show an actionable warning that focuses the relevant field on selection.
   * @param {object} entry - The target field's navigation record.
   * @param {string} text - The localized warning to show under the field title.
   * @returns {HTMLLIElement} A field-specific review item.
   */
  function warningItem(entry, text) {
    const item = document.createElement("li");
    const action = document.createElement("button");
    const title = document.createElement("strong");
    const detail = document.createElement("small");
    action.type = "button";
    action.className = "review-entry";
    title.textContent = t("{0} · Page {1}", entry.title, entry.page);
    detail.textContent = text;
    action.append(title, detail);
    action.addEventListener("click", () => select(entry));
    item.append(action);
    return item;
  }

  /** Cancel work and discard the snapshot captured when the dialog opened. */
  function close() {
    review?.controller.abort();
    review = undefined;
    renderControls();
  }

  /**
   * Validate the answers that would actually be exported, including untouched pages.
   * @param {object[]} entries - Snapshot of the dialog's navigable widget records.
   */
  async function open(entries) {
    close();
    const current = { controller: new AbortController(), preparing: true, running: false, targets: [], entries: new Map() };
    review = current;
    pdfWarnings.replaceChildren();
    nanoWarnings.replaceChildren();
    message(nanoStatus, "");
    message(pdfStatus, "Checking the PDF's rules…");
    renderControls();

    // Metadata validation still works when the PDF's printed text cannot be read.
    const sources = await readSources().catch(() => new Map());
    if (review !== current) return;
    const findings = validateForm(entries, sources);
    pdfWarnings.replaceChildren(...findings.map(({ entry, key, format, width }) => warningItem(entry,
      t(key, copy.language === "es" ? format?.replaceAll("Y", "A") ?? width : format ?? width))));
    message(pdfStatus, findings.length ? "Check the fields below before downloading." : "The PDF rules found no issues in the editable fields.");

    // Only send applied text with its own PDF evidence. Passwords stay out of the model input.
    const reviewedFields = new Set();
    for (const entry of entries) {
      const { field, editable, filled, saved } = entry;
      if (!editable || !filled || field.password || typeof saved !== "string") continue;
      const evidence = validationEvidence(field, sources.get(field)).slice(0, 3).map(text => text.slice(0, 220));
      const key = field.fieldName || field.id;
      if (!evidence.length || reviewedFields.has(key)) continue;
      reviewedFields.add(key);
      current.entries.set(field.id, entry);
      current.targets.push({ id: field.id, value: saved.trim().slice(0, 600), sources: evidence });
    }
    current.preparing = false;
    const hasRequirements = current.targets.some(target => reviewRequirements(target.sources).length);
    message(nanoStatus, hasRequirements ? "Checking AI review availability…"
      : "AI review needs an applied text answer with an explicit instruction in the PDF.");
    renderControls();
    if (hasRequirements) await detectProvider(current);
  }

  /**
   * Prefer on-device review and read cloud settings only if the local model is unavailable.
   * @param {object} current - The dialog snapshot being prepared.
   */
  async function detectProvider(current) {
    try {
      const sdk = await loadSdk();
      const availability = await sdk.deviceAvailability().catch(() => "unavailable");
      if (review !== current) return;
      if (["available", "downloadable", "downloading"].includes(availability)) {
        current.provider = "Nano";
      } else {
        current.config = await loadConfig().catch(() => ({}));
        if (review !== current) return;
        if (sdk.hasCloudConfig(current.config)) current.provider = "Firebase";
      }
      current.sdk = sdk;
    } catch {
      // SDK or configuration errors leave the PDF checks and download available.
    }
    if (review !== current) return;
    message(nanoStatus, current.provider ? "" : "AI review is unavailable. The PDF rules are still checked.");
    renderControls();
  }

  /** Review the current snapshot only after the user chooses the available provider. */
  async function runReview() {
    const current = review;
    if (!current?.provider || current.running) return;
    const { provider, sdk, config, targets, controller } = current;
    const cloud = provider === "Firebase";
    if (cloud && !globalThis.confirm(t("Send the applied text answers and their PDF labels or instructions to Firebase for cloud review? They may contain personal information."))) return;
    current.running = true;
    nanoWarnings.replaceChildren();
    message(nanoStatus, cloud ? "Preparing the Firebase request…" : "Preparing Nano on this device…");
    renderControls();
    try {
      const options = {
        language: copy.language,
        signal: controller.signal,
        onProgress: (batch, total) => {
          if (review === current) message(nanoStatus, "{0} is reviewing answers ({1}/{2})…", provider, batch, total);
        },
      };
      const findings = await (cloud ? sdk.reviewFormWithFirebase(targets, config, options) : sdk.reviewFormOnDevice(targets, options));
      if (review !== current) return;
      const items = findings.flatMap(({ id, message: warning }) => {
        const entry = current.entries.get(id);
        return entry ? [warningItem(entry, warning)] : [];
      });
      nanoWarnings.replaceChildren(...items);
      message(nanoStatus, items.length ? "{0} suggests checking these answers." : "{0} found no additional issues in the answers it reviewed.", provider);
    } catch {
      if (review === current) message(nanoStatus, "{0} could not complete the review. The PDF rules are still checked.", provider);
    } finally {
      current.running = false;
      if (review === current) renderControls();
    }
  }

  /**
   * Update the native download button from the viewer's current permissions.
   * @param {boolean} allowed - Whether the open document can be exported now.
   */
  function allowDownload(allowed) {
    canDownload = allowed;
    renderControls();
  }

  button.addEventListener("click", runReview);
  return { open, close, allowDownload };
}
