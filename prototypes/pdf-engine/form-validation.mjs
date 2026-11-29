import { loadCloudConfig } from "./declaration-panel.mjs";
import { declaredCharacterLimit } from "../nano/form-review.mjs";

const dateFormat = /\b(?:D{1,2}|M{1,2}|Y{2,4}|A{2,4})([./-])(?:D{1,2}|M{1,2}|Y{2,4}|A{2,4})\1(?:D{1,2}|M{1,2}|Y{2,4}|A{2,4})\b/giu;
const datePart = /^(.*?[.!?])\s*Enter\s+(\d)[ -]+digits?\s+(?:(?:for|of)\s+)?(?:the\s+)?(month|day|year)\b/iu;
const emailLabel = /\b(?:e[-– ]?mail|correo electr[oó]nico)\b/iu;
const linePart = /^(.+?)\.\s*(?:Line|L[ií]nea)\s+(\d+)\s+(?:of|de)\s+(\d+)\b/iu;
const digitWidths = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** @param {string} text - The PDF's own fixed-width numeric instruction. */
function declaredDigitWidth(text) {
  if (/\b(?:maximum|max|up to|at least|at most|min|minimum)\b/iu.test(text)) return undefined;
  const digit = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)[ -]+digits?\b/iu.exec(text)?.[1]?.toLowerCase();
  return digitWidths[digit] ?? (Number(digit) || undefined);
}

/**
 * Match complete dates explicitly split into month, day and year by widget captions.
 * @param {object[]} entries - The document's editable widget records.
 * @returns {object[][]} Groups of date part records.
 */
function splitDateGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const part = entry.editable && entry.field.fieldType === "Tx" && !entry.field.password && entry.field.alternativeText?.match(datePart);
    if (!part) continue;
    const [, label, width, role] = part;
    const key = JSON.stringify([entry.page, label.trim().toLowerCase()]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ entry, width: Number(width), name: role.toLowerCase() });
  }
  return [...groups.values()].filter(parts => parts.length === 3 && new Set(parts.map(part => part.name)).size === 3);
}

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
 * Build original labels for rule extraction and keep applied values in a separate local map.
 * @param {object[]} entries - Navigation records for the document.
 * @param {Map<object,string[]>} sources - Source captions by widget.
 * @returns {object} Model candidates and local entries, including complete split email fields.
 */
export function collectPdfRuleFields(entries, sources) {
  const candidates = [];
  const local = new Map();
  const lines = new Map();
  for (const entry of entries) {
    const { field, editable, page } = entry;
    if (!editable || field.password) continue;
    const labels = validationEvidence(field, sources.get(field)?.slice(0, 2)).map(text =>
      text.replace(/^\d+[.)]\s*/u, "").split(/\.\s+(?=(?:enter|write|line|l[ií]nea|escrib[ae]|ingres[ae])\b)/iu)[0]);
    const names = [...new Set(labels)].filter(text => text.length <= 120);
    if (!names.length) continue;
    candidates.push({ id: field.id, labels: names });
    local.set(field.id, entry);

    // PDFs sometimes divide one email address across explicitly numbered continuation lines.
    const part = field.fieldType === "Tx" && field.alternativeText?.match(linePart);
    if (part && emailLabel.test(part[1])) {
      const key = JSON.stringify([page, part[1], part[3]]);
      if (!lines.has(key)) lines.set(key, []);
      lines.get(key).push({ entry, number: Number(part[2]), count: Number(part[3]) });
    }
  }
  const continuations = new Set();
  for (const group of lines.values()) {
    group.sort((a, b) => a.number - b.number);
    if (group.length < 2 || group.length !== group[0].count || !group.every((part, index) => part.number === index + 1)) continue;
    const first = group[0].entry;
    const saved = group.map(({ entry }) => typeof entry.saved === "string" ? entry.saved.trim() : "").join("");
    local.set(first.field.id, { ...first, saved, filled: Boolean(saved), widgets: group.map(({ entry }) => entry.field) });
    for (const { entry } of group.slice(1)) continuations.add(entry.field.id);
  }
  // Represent a split date with one model identifier, while retaining its three local answers.
  for (const parts of splitDateGroups(entries)) {
    const first = parts.find(part => part.name === "month").entry;
    const title = first.title.replace(/\s*·\s*(?:month|mes|box \d+|casilla \d+)$/iu, "");
    local.set(first.field.id, {
      ...first, title, filled: parts.some(part => part.entry.filled), dateParts: parts, widgets: parts.map(part => part.entry.field),
    });
    for (const { entry } of parts) if (entry !== first) continuations.add(entry.field.id);
  }
  return { fields: candidates.filter(field => !continuations.has(field.id)), local };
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
 * Interpret a verified citation using the small set of checks the viewer can execute.
 * @param {object} rule - Rule type and literal PDF text.
 * @param {object|undefined} entry - Original widget and its current applied answer.
 * @returns {object} Whether the rule can run and an optional warning and format.
 */
export function evaluatePdfRule({ kind, quote }, entry) {
  if (!entry) return {};
  const condition = /\b(?:if|unless|when|except|where applicable|si|salvo|cuando|excepto)\b/iu;
  // “If applicable” permits an empty answer, while a filled answer still has to match its format.
  const instruction = quote.replace(/\(\s*if applicable\s*\)/giu, "");
  if (condition.test(instruction)) return {};
  if (kind === "required" && /\b(?:is required|must be (?:completed|filled)|mandatory|obligatori[oa]|debe completarse)[).!]*$/iu.test(quote) &&
    !/\b(?:not|optional|opcional|no|for|para)\b/iu.test(quote)) {
    return { checked: true, warning: entry.filled ? undefined : "Complete this required field." };
  }
  if (entry.field.fieldType !== "Tx" || entry.field.password) return {};
  const value = typeof entry.saved === "string" ? entry.saved.trim() : "";
  if (kind === "digits") {
    const width = declaredDigitWidth(quote);
    if (width && !entry.widgets) {
      const format = width;
      return { checked: true, warning: value && !hasDigits(value, width) ? "Enter exactly {0} digits." : undefined, format };
    }
  }
  if (kind === "email" && emailLabel.test(quote)) {
    const invalid = value && !/^[^\s@]+@[^\s@]+$/u.test(value);
    return { checked: true, warning: invalid ? "Enter a valid email address." : undefined };
  }
  if (kind === "date") {
    const formats = declaredDateFormats({}, [quote]);
    if (formats.length) {
      const invalid = entry.dateParts ? splitDateFindings(entry.dateParts).length > 0
        : value && !formats.some(format => matchesDate(value, format));
      return { checked: true, warning: invalid ? "Enter a valid date in {0} format." : undefined, format: formats.join(" / ") };
    }
  }
  return {};
}

/** @param {string} value - The applied text. @param {number} width - The required digit count. */
function hasDigits(value, width) {
  return /^\d+$/u.test(value) && value.length === width;
}

/** @param {object[]} parts - Month, day and year with their documented widths. */
function splitDateFindings(parts) {
  if (!parts.some(part => part.entry.filled)) return [];
  const findings = parts.filter(({ entry, width }) => !hasDigits(String(entry.saved ?? "").trim(), width))
    .map(({ entry, width }) => ({ entry, key: "Enter {0} digits for this part of the date.", width }));
  if (findings.length) return findings;
  const date = Object.fromEntries(parts.map(({ entry, name, width }) => [name, Number(entry.saved) + (name === "year" && width === 2 ? 2000 : 0)]));
  return calendarDate(date.year, date.month, date.day) ? []
    : [{ entry: parts.find(part => part.name === "day").entry, key: "Check that this calendar date exists." }];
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
  const splitDates = splitDateGroups(entries);
  const dateWidgets = new Set(splitDates.flatMap(parts => parts.map(part => part.entry.field)));
  const digitGroups = new Map();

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
    const formats = textField && !dateWidgets.has(field) ? declaredDateFormats(field, evidence) : [];
    const format = formats.join(" / ");
    const required = widgets.some(widget => widget.field.required ||
      /\(\s*(?:required|obligatori[oa])\s*\)\s*[:.]?\s*$/iu.test(widget.field.alternativeText ?? ""));
    if (!entry.filled && required) {
      findings.push({ entry, key: format ? "Enter the required date in {0} format." : "Complete this required field.", format });
    }
    if (entry.filled && format && typeof entry.saved === "string" && !formats.some(pattern => matchesDate(entry.saved, pattern))) {
      findings.push({ entry, key: "Enter a valid date in {0} format.", format });
    }
    if (!textField || dateWidgets.has(field)) continue;
    const label = field.alternativeText ?? "";
    const width = declaredDigitWidth(label);
    const maxLength = field.maxLen || declaredCharacterLimit(label);
    const value = typeof entry.saved === "string" ? entry.saved.trim() : "";
    if (value && width && !hasDigits(value, width)) findings.push({ entry, key: "Enter exactly {0} digits.", width });
    else if (typeof entry.saved === "string" && maxLength && entry.saved.length > maxLength) {
      findings.push({ entry, key: "Enter no more than {0} characters.", width: maxLength });
    }
    if (value && field.maxLen === 1 && /\b(?:middle initial|inicial del segundo nombre)\b/iu.test(label) &&
      !/^\p{L}\p{M}*$/u.test(value)) {
      findings.push({ entry, key: "Enter one letter for the middle initial." });
    }
    // A documented three-part number is incomplete after any part has been entered.
    const segment = width && /^(.+?)\.\s*(?:Enter\s+)?(first|middle|last|three digits of area code)\b/iu.exec(label);
    if (segment) {
      const key = JSON.stringify([entry.page, segment[1].toLowerCase()]);
      if (!digitGroups.has(key)) digitGroups.set(key, []);
      digitGroups.get(key).push({ role: segment[2].toLowerCase().replace("three digits of area code", "first"), entry, width });
    }
  }

  for (const parts of digitGroups.values()) {
    if (parts.length !== 3 || new Set(parts.map(part => part.role)).size !== 3 || !parts.some(part => part.entry.filled)) continue;
    for (const { entry, width } of parts) {
      if (!entry.filled) findings.push({ entry, key: "Enter exactly {0} digits.", width });
    }
  }
  return findings.concat(splitDates.flatMap(splitDateFindings));
}

/**
 * Display PDF rule findings and offer optional AI review for one dialog opening.
 * @param {Record<string,HTMLElement>} ui - Review dialog controls.
 * @param {function(object):void} select - Open the widget associated with a warning.
 * @param {object} copy - Viewer locale and message helpers.
 * @param {function():Promise<Map<object,string[]>>} readSources - Load the current PDF's printed evidence.
 * @param {function():Promise<object>} loadSdk - Load the browser inference module.
 * @param {function():Promise<object>} loadConfig - Load the viewer's public cloud settings.
 * @param {function(AbortSignal):Promise<object[]>} [readRulePages] - Load printed evidence across the document.
 * @param {function(Set<object>):void} [onRulesChanged] - Refresh field markers after rules arrive.
 * @returns {object} Review lifecycle and export-control methods.
 */
export function createFormValidation(ui, select, copy, readSources,
  loadSdk = () => import("../nano-assistance.mjs"), loadConfig = loadCloudConfig, readRulePages, onRulesChanged = () => {}) {
  const { t, message } = copy;
  const button = ui["review-nano"];
  const pdfStatus = ui["validation-status"];
  const nanoStatus = ui["validation-nano-status"];
  const pdfWarnings = ui["validation-warnings"];
  const nanoWarnings = ui["validation-nano-warnings"];
  const rulesButton = ui["extract-pdf-rules"];
  const rulesStatus = ui["pdf-rules-status"];
  const rulesList = ui["pdf-rule-items"];
  const ruleCache = new WeakMap();
  let documentKey;
  let currentEntries = [];
  let validationSources;
  let review;
  let canDownload = false;

  /** Keep export independent of AI availability and label the action with its actual provider. */
  function renderControls() {
    ui["review-download"].disabled = !canDownload || review?.preparing === true;
    message(button, review?.provider === "Nano" ? "Review answers with Nano on this device"
      : review?.provider === "Firebase" ? "Review answers with Firebase" : "Review answers with AI");
    button.disabled = !review?.provider || !review.targets.length || review.running;
    if (rulesButton) {
      message(rulesButton, review?.provider === "Nano" ? "Extract PDF rules with Nano"
        : review?.provider === "Firebase" ? "Extract PDF rules with Firebase" : "Extract PDF rules with AI");
      rulesButton.disabled = !review?.provider || !review.hasRuleDocument || review.running;
      rulesButton.hidden = ruleCache.has(documentKey);
    }
  }

  /**
   * Show an actionable warning that focuses the relevant field on selection.
   * @param {object|undefined} entry - The target field or undefined for a document-wide rule.
   * @param {string} text - The localized warning to show under the field title.
   * @param {number} [page] - The source page for a document-wide rule.
   * @param {boolean} [invalid] - Whether the item is a locally verified error.
   * @returns {HTMLLIElement} A field-specific review item.
   */
  function warningItem(entry, text, page, invalid = false) {
    const item = document.createElement("li");
    const action = document.createElement(entry ? "button" : "div");
    const title = document.createElement("strong");
    const detail = document.createElement("small");
    action.className = invalid ? "review-entry field-error" : "review-entry";
    title.textContent = entry ? t("{0} · Page {1}", entry.title, entry.page) : t("PDF instructions · Page {0}", page);
    detail.textContent = text;
    action.append(title, detail);
    if (entry) {
      action.type = "button";
      action.addEventListener("click", () => select(entry));
    }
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
    currentEntries = entries;
    const current = {
      controller: new AbortController(), preparing: true, running: false, targets: [], entries: new Map(),
      hasRuleDocument: Boolean(readRulePages && entries.some(entry => entry.editable)),
    };
    review = current;
    pdfWarnings.replaceChildren();
    nanoWarnings.replaceChildren();
    rulesList?.replaceChildren();
    if (rulesStatus) message(rulesStatus, "");
    message(nanoStatus, "");
    message(pdfStatus, "Checking the PDF's rules…");
    renderControls();

    // Metadata validation still works when the PDF's printed text cannot be read.
    const sources = await readSources().catch(() => new Map());
    if (review !== current) return;
    validationSources = sources;
    if (current.hasRuleDocument && !ruleCache.has(documentKey)) {
      current.sources = sources;
      current.ruleFields = collectPdfRuleFields(entries, sources);
    }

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
    onRulesChanged(refreshRuleResults());
    message(nanoStatus, current.targets.length ? "Checking AI review availability…"
      : "Apply a text answer in a field with a readable label to review it with AI.");
    renderControls();
    if (current.targets.length || (current.hasRuleDocument && !ruleCache.has(documentKey))) await detectProvider(current);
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
    if (current.targets.length) message(nanoStatus, current.provider ? "" : "AI review is unavailable. The PDF rules are still checked.");
    if (rulesStatus && current.hasRuleDocument && !current.provider && !ruleCache.has(documentKey)) {
      message(rulesStatus, "AI rule extraction is unavailable.");
    }
    renderControls();
  }

  /** Review the current snapshot only after the user chooses the available provider. */
  async function runReview() {
    const current = review;
    if (!current?.provider || !current.targets.length || current.running) return;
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

  /** Evaluate cached rules against the latest applied values and refresh the open list. */
  function refreshRuleResults() {
    const invalid = new Set();
    if (validationSources) {
      const findings = validateForm(currentEntries, validationSources);
      for (const { entry } of findings) invalid.add(entry.field);
      if (review && !review.preparing) {
        pdfWarnings.replaceChildren(...findings.map(({ entry, key, format, width }) => warningItem(entry,
          t(key, copy.language === "es" ? format?.replaceAll("Y", "A") ?? width : format ?? width), undefined, true)));
        message(pdfStatus, findings.length ? "Check the fields below before downloading." : "The PDF rules found no issues in the editable fields.");
      }
    }
    const cached = ruleCache.get(documentKey);
    if (!cached) return invalid;
    const { local } = collectPdfRuleFields(currentEntries, cached.sources);
    const items = [];
    // Derive errors from saved answers each time, preserving the original citations.
    for (const rule of cached.rules) {
      const entry = local.get(rule.fieldId);
      const { checked, warning, format } = evaluatePdfRule(rule, entry);
      if (warning) {
        for (const field of entry.widgets ?? [entry.field]) invalid.add(field);
      }
      if (!review || review.preparing) continue;
      const formatLabel = copy.language === "es" && typeof format === "string" ? format.replaceAll("Y", "A") : format;
      const summary = warning ? t(warning, formatLabel)
        : t(checked ? "Rule checked." : "Check this instruction manually.");
      const invalidPart = warning && entry?.dateParts && splitDateFindings(entry.dateParts)[0]?.entry;
      const destination = invalidPart ? { ...invalidPart, title: entry.title } : entry;
      items.push(warningItem(destination, t("{0} Source on page {1}: “{2}”", summary, rule.page, rule.quote), rule.page, Boolean(warning)));
    }
    if (review && !review.preparing) {
      rulesList.replaceChildren(...items);
      message(rulesStatus, items.length ? "{0} extracted {1} cited PDF rules." : "{0} found no rules it could cite.", cached.provider, items.length);
    }
    return invalid;
  }

  /**
   * Bind validation to the current PDF instance and its latest applied answers.
   * @param {object|undefined} key - The opened PDF document.
   * @param {object[]} entries - Latest navigation records.
   * @returns {Set<object>} Widgets with a confirmed rule violation.
   */
  function updateDocument(key, entries) {
    if (key !== documentKey) {
      close();
      validationSources = undefined;
    }
    documentKey = key;
    currentEntries = entries;
    return refreshRuleResults();
  }

  /** Extract rules once for the open PDF, retaining the result across dialog openings. */
  async function runRuleExtraction() {
    const current = review;
    const key = documentKey;
    if (!key || !current?.provider || !current.hasRuleDocument || current.running || ruleCache.has(key)) return;
    const { provider, sdk, config, ruleFields, controller, sources } = current;
    if (config && !globalThis.confirm(t("Send printed PDF excerpts and field labels to Firebase to extract rules? Form answers are excluded. Printed text may contain personal information."))) return;
    current.running = true;
    renderControls();
    rulesList.replaceChildren();
    message(rulesStatus, "Reading the PDF instructions…");
    try {
      const pages = await readRulePages(controller.signal);
      if (review !== current) return;
      const rules = await sdk.extractPdfRules(pages, ruleFields.fields, {
        signal: controller.signal, config,
        onProgress: (batch, total) => {
          if (review === current) message(rulesStatus, "{0} is extracting PDF rules ({1}/{2})…", provider, batch, total);
        },
      });
      if (review !== current) return;
      // Keep one result when overlapping excerpts cite the same text with or without its item number.
      const unique = new Map();
      for (const rule of rules) {
        const citation = rule.quote.replace(/^\d{1,3}[.)]\s+/u, "").replace(/\s+/gu, " ").trim().toLowerCase();
        const identity = JSON.stringify([rule.page, rule.fieldId, rule.kind, citation]);
        const previous = unique.get(identity);
        if (!previous || previous.quote.length < rule.quote.length) unique.set(identity, rule);
      }
      ruleCache.set(key, { rules: [...unique.values()], provider, sources });
      onRulesChanged(refreshRuleResults());
    } catch {
      if (review === current) message(rulesStatus, "{0} could not extract the PDF rules.", provider);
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
  rulesButton?.addEventListener("click", runRuleExtraction);
  return { open, close, allowDownload, updateDocument };
}
