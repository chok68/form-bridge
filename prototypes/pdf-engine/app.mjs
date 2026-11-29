import { getDocument, GlobalWorkerOptions, AnnotationMode, PermissionFlag } from "/pdfjs/build/pdf.mjs";
import { applyValue, editorType, fieldBox, fieldValue, readFields, sortFieldsVisually, supportsTranslation } from "./fields.mjs";
import { attachPreviewDrag, guideRoute, textBoxes } from "./guide.mjs";
import { sample } from "../nano/field-assistance.mjs";
import { createDeclarationPanel } from "./declaration-panel.mjs";
import { createRequesterPanel } from "./requester-panel.mjs";
import { createFormNavigation, shortFieldLabel } from "./form-navigation.mjs";
import { createCopy } from "./localization.mjs";
import { findPrintedCandidates, findPrintedEvidence, findPrintedLabels, findW9SDateLabels, isVaForm, outsidePrintedSpans, pdfFieldTitle, readableFieldLabel, spanishGuidance } from "./field-guidance.mjs";
import { readFormContext, verifiedFormSummary } from "./form-context.mjs";
import { createUploadedFieldPanel } from "./uploaded-field-panel.mjs";
import { isMC030, mc030Guidance } from "./mc030-fields.mjs";
import { findIRS1040Labels } from "./irs1040-fields.mjs";
import { createPageNamePanel, createPageSnapshot, normalizePageBox } from "./page-name-panel.mjs";
import { createOcrPanel, mergePageText, recognizePage } from "./page-ocr.mjs";
import { mountNanoConversation, mountNanoToasts } from "../nano/nano-feedback.mjs";

GlobalWorkerOptions.workerSrc = "/pdfjs/build/pdf.worker.mjs";
const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(node => [node.id, node]));
const copy = createCopy();
const { t, message } = copy;
const localizeAria = copy.bind(document);
const showToast = mountNanoToasts(ui["nano-toasts"], t);
mountNanoConversation(ui, t);
const requester = createRequesterPanel(ui, undefined, copy, markNanoFields);
const declaration = createDeclarationPanel(ui, undefined, undefined, copy, markNanoFields);
const uploadedField = createUploadedFieldPanel(ui, copy, refreshGeneratedGuidance, undefined, markNanoFields);
const pageNaming = createPageNamePanel(ui, copy, applyPageNames, undefined, group => showNanoFields("page-names", group),
  (key, applied) => showToast(key, applied ? "completed" : "failed", "page-order", ui["nano-conversation"]));
const pageOcr = createOcrPanel(ui, copy, applyOcrText, scanPrintedPage, refreshPageNaming);
const navigation = createFormNavigation(ui, selectLocation, copy, readValidationSources, readRulePages);
const splitWorkspace = window.matchMedia("(min-width: 700px) and (min-height: 400px)");
const touchInput = window.matchMedia("(any-pointer: coarse)");
let loadingTask;
let pdf;
let page;
let fields = [];
let pageFields = [];
let fieldLocations = [];
const drafts = new Map();
let active;
let fileName = "";
let formContext;
let canFill = false;
let openedSampleUrl;
let vaForm = false;
let mc030Form = false;
let busy = false;
let renderGeneration = 0;
let paintedWidth = 0;
let guideFrame;
const pageText = new WeakMap();
const validationSources = new WeakMap();
const pageSpans = new WeakMap();
const scannedSpans = new WeakMap();
const pageScans = new WeakMap();
let scanQueue = Promise.resolve();
const namedPages = new WeakSet();
const printedLabels = new WeakMap();
const printedEvidence = new WeakMap();
const pdfCandidates = new WeakMap();
const ocrCandidates = new WeakMap();
const fieldSections = new WeakMap();
const suggestedPageNames = new WeakMap();
const nanoGroups = new Map();
let nanoActive = new Set();
let guideBoxes = new Map();
let guideText = [];

/**
 * Display the latest operation status.
 * @param {string} key - Status message template.
 * @param {boolean} error - Whether the operation failed.
 * @param {...(number|string)} values - Values for the message template.
 */
function status(key, error = false, ...values) {
  message(ui.status, key, ...values);
  ui.status.classList.toggle("error", error);
}

/**
 * Lock document controls during navigation, loading, and export.
 * @param {boolean} value - Whether an operation is in progress.
 */
function setBusy(value) {
  busy = value;
  ui.samples.disabled = value;
  ui.file.disabled = value;
  ui.download.disabled = value || !pdf || !canFill;
  ui["previous-page"].disabled = value || !page || page.pageNumber === 1;
  ui["next-page"].disabled = value || !page || page.pageNumber === pdf.numPages;
  ui["field-list"].disabled = value || fields.length === 0;
  ui.editor.querySelector('button[type="submit"]').disabled = value;
  ui["requester-panel"].disabled = value;
  ui["editor-fields"].disabled = value;
  ui["field-info"].disabled = value || !active;
  refreshFieldNavigation();
  refreshPageNaming();
}

/**
 * Use the English PDF's human-readable label when available.
 * @param {object} field - A detected widget.
 * @returns {string} Field label.
 */
function originalFieldLabel(field) {
  if (isRequesterField(field)) return sample.fieldLabel;
  const name = field.fieldName || "Unnamed field";
  return field.alternativeText?.trim() || (supportsTranslation(field) ? "Multiline text · " + name : name);
}

/**
 * Present a field using the selected language and the recognized form metadata.
 * @param {object} field - A detected widget.
 * @param {number} number - One-based page number.
 * @param {number} position - One-based widget index on that page.
 * @returns {object} Title, assistance text, and label provenance for the viewer.
 */
function describeField(field, number, position) {
  const original = originalFieldLabel(field);
  const requester = isRequesterField(field);
  const mc030 = mc030Form && mc030Guidance(field, copy.language);
  if (mc030) return { ...mc030, option: mc030.title };
  if (copy.language === "en" && (vaForm || requester) && field.fieldType !== "Sig") {
    return { title: shortFieldLabel(original), option: original };
  }
  const located = printedLabels.get(field);
  if (located?.titles) {
    const title = located.titles[copy.language];
    return { title, option: title, localized: true };
  }
  const label = located?.text ?? readableFieldLabel(field);
  const suggestion = !label && suggestedPageNames.get(field);
  if (copy.language === "es") {
    const guidance = spanishGuidance(field, number, vaForm, requester);
    if (guidance) return { title: guidance[0], help: guidance[1], option: guidance[0] };
    const generated = uploadedField.guidanceFor(field);
    if (generated) {
      const source = label ?? original;
      return { title: generated[0], help: generated[1], suggested: Boolean(suggestion), option: generated[0] + " · " + source };
    }
  }
  if (field.fieldType === "Sig") {
    const title = t("Signature");
    return { title, option: label ? title + " · " + label : title };
  }
  if (suggestion) {
    const title = suggestion[copy.language];
    return { title, option: title, localized: true, suggested: true };
  }
  const title = label ? pdfFieldTitle(label, copy.language) : t("Field {0}", position);
  const source = label ?? original;
  return { title, label, missing: !label, help: copy.language === "es" ? located?.help : undefined,
    option: title === source ? title : title + " · " + source };
}

/** Refresh the field search options without changing the active widget or its draft. */
function refreshFieldList() {
  ui["field-list"].replaceChildren(...fields.map((field, index) => {
    const label = describeField(field, page.pageNumber, index + 1).option;
    return new Option((nanoActive.has(field) ? "✨ " : "") + label, field.id);
  }));
  ui["field-list"].value = active?.id ?? "";
  for (const [index, button] of [...ui.hotspots.children].entries()) {
    button.setAttribute("aria-label", describeField(fields[index], page.pageNumber, index + 1).option);
    button.setAttribute("data-nano-active", String(nanoActive.has(fields[index])));
  }
}

/** Show the current field's title, instructions, and PDF location. */
function refreshFieldPresentation() {
  const position = fields.indexOf(active) + 1;
  const description = active && describeField(active, page.pageNumber, position);
  const generated = uploadedField.guidanceFor(active);
  const located = printedLabels.get(active);
  const verifiedHelp = located?.helpByLanguage?.[copy.language];
  const sourceLabel = located?.text ?? located?.titles?.en ?? description?.label ?? (active && readableFieldLabel(active)) ??
    (active && isRequesterField(active) ? sample.fieldLabel : undefined) ??
    (active?.fieldType === "Sig" ? "Signature" : undefined);
  const label = sourceLabel ?? suggestedPageNames.get(active)?.en;
  // Replace the initial hint with the AI explanation so the panel shows a single answer.
  const help = generated?.[1] ?? verifiedHelp ?? description?.help ?? defaultFieldHelp(active, label, description?.title);
  ui.heading.textContent = description ? `${position}/${fields.length}: ${description.title}` : t("Choose a field");
  ui["field-info"].disabled = busy || !active;
  ui["requester-help"].hidden = !active || !isRequesterField(active);
  ui["heading-nano-mark"].hidden = !nanoActive.has(active);
  ui["field-reference"].textContent = active?.fieldName ? t("PDF reference: {0}", active.fieldName) : "";
  ui["field-help"].textContent = help;
  ui["field-help"].lang = generated ? "es" : copy.language;
  ui["page-field-name-source"].hidden = !description?.suggested;
  const context = showFormContext(label);
  uploadedField.select(active, label, { form: formContext, source: context,
    cloudLabel: sourceLabel, cloudSource: openedSampleUrl ? context : undefined,
    capture: active?.rect && page ? focusedCrop(active, position, page) : undefined,
    unavailable: page && !fields.length ? "No interactive fields were detected on this page." : undefined });
  const translation = active && !ui.editor.hidden && !isRequesterField(active) && supportsTranslation(active);
  declaration.select(translation ? active : undefined);
  ui["answer-label"].textContent = t(translation ? "English translation" : "Field value");
  ui.answer.lang = translation ? "en" : copy.language;
}

/**
 * Give an immediate explanation based on the widget type or a readable label.
 * @param {object|undefined} field - Selected PDF widget.
 * @param {string|undefined} label - Readable source for the field's meaning.
 * @param {string|undefined} title - The field's display title.
 * @returns {string} Localized guidance available without Nano.
 */
function defaultFieldHelp(field, label, title) {
  if (!field) return t("Select a field in the PDF to see its explanation.");
  if (field.fieldType === "Sig") return t("This space is reserved for a signature.");
  if (field.checkBox) return t("Use this checkbox to select the option printed next to it.");
  if (label) return t("The highlighted box is for “{0}”.", title);
  return t("The field’s label is pending. Nano can read the highlighted area when local image support is available.");
}

/**
 * Display supporting PDF excerpts and reuse those same excerpts for local explanations.
 * @param {string|undefined} label - The source label already displayed in the editor.
 * @returns {object|undefined} Printed context for the active field, when available.
 */
function showFormContext(label) {
  const formTitle = formContext?.title;
  const formInstructions = formContext?.instructions;
  const section = fieldSections.get(active);
  const nearbyText = printedEvidence.get(active)?.filter(text => text !== label && text !== section).slice(0, 2);
  const verifiedSummary = verifiedFormSummary(formTitle, copy.language);
  const summary = verifiedSummary ?? uploadedField.summaryFor(formContext);
  ui["form-context-summary"].lang = verifiedSummary ? copy.language : "es";
  const excerpts = {
    "form-context-title": formTitle,
    "form-context-instructions": formInstructions,
    "form-context-section": section,
    "form-context-nearby": nearbyText?.join("\n"),
    "form-context-summary": summary,
  };
  for (const [id, text] of Object.entries(excerpts)) {
    ui[id].textContent = text ?? "";
    ui[id].hidden = !text;
  }
  const available = formTitle || formInstructions || section || nearbyText?.length;
  ui["form-context"].hidden = !available && !active?.fieldName;
  return available ? { formTitle, formInstructions, section, nearbyText, includeFormSummary: !summary } : undefined;
}

/**
 * Highlight only the widgets covered by the active Nano call or batch.
 * @param {object[]} group - The widgets captured when the request started.
 * @param {{id:number,phase:string}} detail - The local inference request and its current stage.
 */
function markNanoFields(group, detail) {
  showNanoFields(detail.id, detail.phase === "started" ? group : []);
}

/**
 * Replace one operation's marks while preserving any other active Nano operations.
 * @param {number|string} key - An inference request ID or the page-naming operation.
 * @param {object[]} group - The widgets to mark, or an empty array to clear the operation.
 */
function showNanoFields(key, group) {
  if (group.length) nanoGroups.set(key, group);
  else if (!nanoGroups.delete(key)) return;
  nanoActive = new Set([...nanoGroups.values()].flat());
  ui["heading-nano-mark"].hidden = !nanoActive.has(active);
  ui["show-active-nano-group"].hidden = !nanoGroups.has("page-names");
  refreshFieldList();
  refreshFieldNavigation();
}

/** Offer page naming only after PDF.js has finished looking for captions on the active page. */
function refreshPageNaming() {
  if (!page || !namedPages.has(page)) {
    pageNaming.select();
    return;
  }
  if (!canFill) {
    pageNaming.select({ page, targets: [], locked: true, unavailable: "This PDF restricts field editing." });
    return;
  }
  const activePage = page;
  const viewport = activePage.getViewport({ scale: 1 });
  const editable = fields.filter(field => editorType(field) !== "unsupported");
  const targets = fields.flatMap((field, index) => {
    const kind = editorType(field);
    if (kind === "unsupported" || !describeField(field, activePage.pageNumber, index + 1).missing) return [];
    return [{ field, ...fieldTarget(field, index + 1, viewport) }];
  });
  pageNaming.select({
    page: activePage, targets, locked: busy, aspectRatio: viewport.width / viewport.height,
    editableCount: editable.length, createOrder: () => createPageOrder(activePage, viewport, editable),
    waitingForOcr: ["queued", "started"].includes(pageOcr.status()),
    isFocused: field => uploadedField.isAnalyzing(field),
    createSnapshot: () => createPageSnapshot(activePage, AnnotationMode.DISABLE),
  });
}

/**
 * Tie a Nano reading order to the page and existing PDF widgets at the time of the request.
 * @param {object} sourcePage - The active PDF.js page.
 * @param {object} viewport - Page coordinates at scale one.
 * @param {object[]} editable - Editable widgets visible to the model.
 * @returns {object} Markers for Nano and a function that applies its validated order.
 */
function createPageOrder(sourcePage, viewport, editable) {
  const originalSelection = active;
  const byId = new Map();
  const targets = editable.map((field, index) => {
    // Share the nearby printed labels with the model using the same evidence as the connector.
    const target = fieldTarget(field, index + 1, viewport);
    byId.set(target.id, field);
    return target;
  });

  /** @param {string[]} order - Validated widget IDs in the reading order. */
  function apply(order) {
    if (page !== sourcePage || busy) return false;
    const ordered = order.map(id => byId.get(id));
    let next = 0;
    // Keep view-only positions and reuse the same objects that hold drafts and PDF values.
    fields = fields.map(field => editorType(field) === "unsupported" ? field : ordered[next++]);
    pageFields[sourcePage.pageNumber - 1] = fields;
    refreshFieldLocations();
    ui.hotspots.replaceChildren(...fields.map(makeHotspot));
    refreshFieldList();
    refreshFieldPresentation();
    refreshFieldNavigation();
    refreshHighlight();
    if (active === originalSelection) void selectLocation({ page: sourcePage.pageNumber, field: ordered[0] });
    return true;
  }
  return { targets, apply };
}

/**
 * Describe a widget and its independent text readings in the page's coordinate grid.
 * @param {object} field - The widget to identify.
 * @param {number} position - One-based position on the page.
 * @param {object} viewport - The page at scale 1.
 * @param {object|undefined} focusedPage - Include nearby row headings for this specific widget.
 * @returns {object} The bounded local model input, without field values.
 */
function fieldTarget(field, position, viewport, focusedPage) {
  const box = fieldBox(viewport, field.rect);
  /**
   * Collect text surrounding the widget, including its shared row heading if available.
   * @param {object[]} local - Nearby candidates.
   * @param {object[]} spans - Printed spans from the same engine.
   */
  function source(local, spans = []) {
    // A row can start with a shared label before several adjacent widgets.
    const row = focusedPage ? spans.filter(span => {
      const middle = span.top + span.height / 2;
      return middle >= box.top - 1 && middle <= box.top + box.height + 1 &&
        span.left + span.width <= box.left + 1 && /\p{L}{2}/u.test(span.text) && span.text.length <= 160;
    }).sort((first, second) => second.left - first.left).slice(0, 2) : [];
    const candidates = [...row, ...local].filter((span, index, all) => all.findIndex(other => other.text === span.text) === index);
    return candidates.slice(0, focusedPage ? 4 : 3).map(span => ({ text: span.text, ...normalizePageBox(span, viewport) }));
  }
  const printed = focusedPage && outsidePrintedSpans(fields,
    new Map(fields.map(widget => [widget.id, fieldBox(viewport, widget.rect)])), pageSpans.get(focusedPage) ?? []);
  const pdfjs = source(pdfCandidates.get(field) ?? [], printed || []);
  const tesseract = source(ocrCandidates.get(field) ?? [], scannedSpans.get(focusedPage));
  return {
    id: "F" + position, kind: editorType(field), ...normalizePageBox(box, viewport),
    ...(focusedPage && { reference: field.fieldName?.slice(0, 200) }),
    ...(pdfjs.length || tesseract.length ? { sources: { pdfjs, tesseract } } : {}),
  };
}

/**
 * Prepare the selected widget's own crop, using OCR only if its results have arrived.
 * @param {object} field - Current selected widget.
 * @param {number} position - One-based position.
 * @param {object} sourcePage - PDF.js page owning the widget.
 * @returns {function():object} Capture options created when the request starts.
 */
function focusedCrop(field, position, sourcePage) {
  return () => ({
    target: fieldTarget(field, position, sourcePage.getViewport({ scale: 1 }), sourcePage),
    snapshot: createPageSnapshot(sourcePage, AnnotationMode.DISABLE, true),
  });
}

/**
 * Apply local suggestions only to unresolved widgets on the page that started the pass.
 * @param {object} sourcePage - The original PDF.js page.
 * @param {object[]} proposals - Widget references and validated bilingual titles.
 * @returns {number} The number of displayed suggestions.
 */
function applyPageNames(sourcePage, proposals) {
  if (sourcePage !== page) return 0;
  let applied = 0;
  for (const { field, titles } of proposals) {
    const index = fields.indexOf(field);
    if (index < 0 || uploadedField.isAnalyzing(field) || !describeField(field, sourcePage.pageNumber, index + 1).missing) continue;
    suggestedPageNames.set(field, titles);
    applied++;
  }
  if (applied) {
    // Refresh names without replacing the editor or changing any field values.
    refreshFieldList();
    refreshFieldPresentation();
    refreshFieldNavigation();
    refreshPageNaming();
  }
  return applied;
}

/**
 * Show a generated label everywhere the widget appears, without replacing the open editor.
 * @param {object} field - The widget that received guidance.
 */
function refreshGeneratedGuidance(field, titles) {
  if (!pageFields.some(widgets => widgets.includes(field))) return;
  if (titles) suggestedPageNames.set(field, titles);
  if (fields.includes(field)) refreshFieldList();
  refreshFieldPresentation();
  refreshFieldNavigation();
  refreshPageNaming();
}

/**
 * Identify the W-9S requester widget that already has a structured editor.
 * @param {object|undefined} field - The current widget, if any.
 * @returns {boolean} Whether to use the requester editor.
 */
function isRequesterField(field) {
  return openedSampleUrl === "/samples/" + sample.pdfFile && field?.fieldName === sample.widgetName;
}

/**
 * Read the value currently displayed in the active field editor.
 * @param {object} field - Selected text or checkbox widget.
 * @returns {string|boolean} The current draft.
 */
function editorValue(field) {
  return field.checkBox ? ui.checked.checked : ui.answer.value;
}

/** Preserve the editable value when moving to another field in the same PDF. */
function rememberDraft() {
  if (!pdf || !canFill || !active || editorType(active) === "unsupported") return;
  const value = editorValue(active);
  if (value === fieldValue(pdf, active)) drafts.delete(active);
  else drafts.set(active, value);
}

/** Update nearby cards and progress using the current PDF and unapplied answers. */
function refreshFieldNavigation() {
  const entries = canFill && pdf ? fieldLocations.flatMap(location => {
    const { field, page: number, position, editable } = location;
    const signature = field.fieldType === "Sig";
    if (!editable && !signature && field !== active) return [];
    const title = describeField(field, number, position).title;
    const nano = nanoActive.has(field);
    if (!editable) return [{ ...location, title, nano, status: "View only" }];
    const saved = fieldValue(pdf, field);
    const draft = field === active ? editorValue(field) : drafts.get(field);
    const hasDraft = draft !== undefined && draft !== saved;
    const filled = Boolean(typeof saved === "string" ? saved.trim() : saved);
    const preview = hasDraft ? draft : saved;
    const narrative = supportsTranslation(field) && !isRequesterField(field);
    return [{
      ...location,
      title,
      nano,
      status: hasDraft ? "Draft" : filled ? "Filled" : "Empty",
      filled,
      saved,
      preview: field.password ? "" : preview === true ? t("Selected") : preview || "",
      narrative,
      spanish: narrative && declaration.getSpanishReading(field, preview),
    }];
  }) : [];
  navigation.render(entries, active, busy, Boolean(pdf && canFill), pdf);
}

/**
 * Read and share page text between the viewer and full-form validation.
 * @param {object} sourcePage - The PDF.js page proxy.
 * @returns {Promise<object>} Positioned PDF.js text content, if available.
 */
function readPageText(sourcePage) {
  if (!pageText.has(sourcePage)) pageText.set(sourcePage, sourcePage.getTextContent().catch(() => ({ items: [] })));
  return pageText.get(sourcePage);
}

/**
 * Share serial, annotation-free OCR between the visible page and rule extraction.
 * @param {object} sourcePage - The PDF.js page to scan.
 * @returns {Promise<object[]>} Recognized spans.
 */
function scanPrintedPage(sourcePage) {
  if (!pageScans.has(sourcePage)) {
    const scan = scanQueue.then(() => recognizePage(sourcePage, AnnotationMode.DISABLE));
    pageScans.set(sourcePage, scan);
    scanQueue = scan.catch(() => pageScans.delete(sourcePage));
  }
  return pageScans.get(sourcePage);
}

/**
 * Read document instructions, including pages without editable widgets.
 * @param {AbortSignal} signal - Stop scanning when the originating review closes.
 * @returns {Promise<object[]>} Printed text outside widget rectangles by page number.
 */
async function readRulePages(signal) {
  const sourceDocument = pdf;
  const widgetsByPage = pageFields;
  const result = [];
  // Read one page at a time to avoid queuing unnecessary OCR when the dialog closes.
  for (const [index, widgets] of widgetsByPage.entries()) {
    signal.throwIfAborted();
    const sourcePage = await sourceDocument.getPage(index + 1);
    const viewport = sourcePage.getViewport({ scale: 1 });
    const boxes = new Map(widgets.map(field => [field.id, fieldBox(viewport, field.rect)]));
    const printed = outsidePrintedSpans(widgets, boxes, textBoxes(viewport, await readPageText(sourcePage)));
    const cachedOcr = scannedSpans.get(sourcePage) ?? [];
    const scanned = printed.some(span => /\p{L}{2}/u.test(span.text)) ? cachedOcr
      : outsidePrintedSpans(widgets, boxes, await scanPrintedPage(sourcePage).catch(() => []));
    const text = mergePageText(printed, scanned).map(span => span.text).join(" ");
    if (text.trim()) result.push({ page: index + 1, text });
  }
  signal.throwIfAborted();
  return result;
}

/**
 * Collect source captions from pages with editable fields, even before their first render.
 * @returns {Promise<Map<object,string[]>>} Printed and metadata evidence keyed by widget.
 */
async function readValidationSources() {
  const sourceDocument = pdf;
  const pages = pageFields;
  const pending = pages.map(async (widgets, index) => {
    const editable = widgets.filter(field => editorType(field) !== "unsupported");
    if (!editable.length) return [];
    const sourcePage = await sourceDocument.getPage(index + 1);

    // Reuse the same spatial matching as field assistance and the same page text cache.
    if (!validationSources.has(sourcePage)) {
      validationSources.set(sourcePage, readPageText(sourcePage).then(text => {
        const viewport = sourcePage.getViewport({ scale: 1 });
        const spans = textBoxes(viewport, text);
        const boxes = new Map(widgets.map(field => [field.id, fieldBox(viewport, field.rect)]));
        const labels = findPrintedLabels(widgets, boxes, spans);
        const evidence = findPrintedEvidence(widgets, boxes, spans);
        return editable.map(field => [field, [labels.get(field)?.text, readableFieldLabel(field), ...(evidence.get(field) ?? [])]]);
      }));
    }
    const entries = await validationSources.get(sourcePage);
    return entries.map(([field, evidence]) => [field, [...evidence, ...(printedEvidence.get(field) ?? [])]]);
  });
  // A failed page does not discard metadata checks or source text from the other pages.
  const results = await Promise.allSettled(pending);
  return new Map(results.flatMap(result => result.status === "fulfilled" ? result.value : []));
}

/**
 * Open a PDF and detect its first page.
 * @param {object} source - PDF.js source containing a URL or bytes.
 * @param {string} name - File name used by the viewer and download.
 */
async function openPdf(source, name) {
  setBusy(true);
  status("Opening PDF…");

  // Clear the previous document before replacing its worker.
  renderGeneration++;
  pdf = page = active = undefined;
  fields = [];
  pageFields = [];
  fieldLocations = [];
  formContext = undefined;
  pageOcr.select();
  ui["form-context"].open = false;
  drafts.clear();
  canFill = false;
  vaForm = false;
  mc030Form = false;
  openedSampleUrl = source.url;
  guideBoxes.clear();
  guideText = [];
  ui.hotspots.replaceChildren();
  refreshPageNaming();
  ui["field-list"].replaceChildren();
  message(ui["page-label"], "Page");
  ui.canvas.width = ui.canvas.height = 0;
  selectField();
  try {
    await loadingTask?.destroy();
    loadingTask = getDocument({
      ...source,
      enableXfa: false,
      standardFontDataUrl: "/pdfjs/standard_fonts/",
      cMapUrl: "/pdfjs/cmaps/",
      cMapPacked: true,
      wasmUrl: "/pdfjs/wasm/",
    });
    pdf = await loadingTask.promise;
    const permissions = await pdf.getPermissions();
    canFill = !permissions || permissions.has(PermissionFlag.FILL_INTERACTIVE_FORMS) ||
      permissions.has(PermissionFlag.MODIFY_ANNOTATIONS);
    pageFields = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const sourcePage = await pdf.getPage(index + 1);
      const widgets = await readFields(sourcePage);
      return sortFieldsVisually(widgets, sourcePage.getViewport({ scale: 1 }));
    }));
    vaForm = isVaForm(pageFields);
    mc030Form = isMC030(pageFields);
    refreshFieldLocations();
    fileName = name;
    const first = canFill && fieldLocations.find(location => location.editable);
    await showPage(first?.page ?? 1, first?.field);
  } catch {
    pdf = page = undefined;
    fields = [];
    fieldLocations = [];
    canFill = false;
    selectField();
    status("Could not open the PDF.", true);
  } finally {
    setBusy(false);
  }
  if (active) focusFieldEditor();
}

/** Update the shared page, field card, and review sequence after ordering. */
function refreshFieldLocations() {
  fieldLocations = pageFields.flatMap((widgets, index) => widgets.map((field, position) => ({
    field, page: index + 1, position: position + 1, editable: editorType(field) !== "unsupported",
  })));
}

/**
 * Show a page and populate its field list.
 * @param {number} number - One-based page number.
 * @param {object|undefined} preferred - Widget requested by a field card.
 */
async function showPage(number, preferred) {
  renderGeneration++;
  const nextPage = await pdf.getPage(number);

  // Keep the active field and its controls in sync with the displayed page.
  pageOcr.select();
  page = nextPage;
  fields = pageFields[number - 1];
  paintedWidth = 0;
  ui.hotspots.replaceChildren();
  refreshPageNaming();
  message(ui["page-label"], "Page {0} of {1}", number, pdf.numPages);
  refreshFieldList();
  selectField(preferred || (canFill && fields.find(field => editorType(field) !== "unsupported")) || fields[0]);
  ui["pdf-scroll"].scrollTop = 0;
  await paintPage();
  status(canFill ? "" : "This PDF restricts field editing.");
  pageOcr.select(nextPage);
}

/**
 * Fit the page width and reserve space for the tallest field at the same zoom level.
 * @param {object} base - The PDF.js viewport at scale one.
 * @returns {number} Display width in CSS pixels.
 */
function previewWidth(base) {
  const scrollport = ui["pdf-scroll"];
  const availableWidth = Math.min(scrollport.clientWidth, 850);
  if (!splitWorkspace.matches || !fields.length) return Math.max(1, availableWidth);

  // Keep a common scale across fields while ensuring even multiline boxes can be revealed.
  const fieldHeight = Math.max(...fields.map(field => fieldBox(base, field.rect).height));
  const availableHeight = Math.max(1, scrollport.clientHeight - 24);
  return Math.max(1, Math.min(availableWidth, Math.floor(base.width * availableHeight / fieldHeight)));
}

/** Render the page and place hotspots using the same viewport. */
async function paintPage() {
  if (!page || !pdf) return;

  // Render to a fresh canvas so overlapping resize tasks cannot reset the visible page.
  const generation = ++renderGeneration;
  const base = page.getViewport({ scale: 1 });
  const width = previewWidth(base);
  const viewport = page.getViewport({ scale: width / base.width });
  const canvas = document.createElement("canvas");
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.ceil(viewport.width * ratio);
  canvas.height = Math.ceil(viewport.height * ratio);
  // Cache page text across repaints while keeping guidance optional.
  const [, text] = await Promise.all([page.render({
    canvas,
    viewport,
    transform: [ratio, 0, 0, ratio, 0, 0],
    annotationMode: AnnotationMode.ENABLE_STORAGE,
  }).promise, readPageText(page)]);
  if (generation !== renderGeneration) return;

  // Look for printed captions once per page at a stable scale, independent of display zoom.
  if (!namedPages.has(page)) {
    namedPages.add(page);
    const spans = textBoxes(base, text);
    pageSpans.set(page, spans);
    storeCandidates(pdfCandidates, base, spans);
    updatePageContext(base, spans);
  }

  // Apply the rendered canvas and its matching hit targets together.
  paintedWidth = width;
  canvas.id = "canvas";
  canvas.setAttribute("aria-label", t("Original PDF page"));
  ui.canvas.replaceWith(canvas);
  ui.canvas = canvas;
  ui.paper.style.width = viewport.width + "px";
  ui.paper.style.height = viewport.height + "px";
  guideBoxes = new Map(fields.map(field => [field.id, fieldBox(viewport, field.rect)]));
  refreshGuideText(base);
  ui.hotspots.replaceChildren(...fields.map(makeHotspot));
  refreshHighlight();
  revealActiveField();
}

/**
 * Keep the connector obstacle map aligned with the same PDF text and OCR used for model guidance.
 * @param {object} viewport - Page viewport at scale one.
 */
function refreshGuideText(viewport) {
  const scale = paintedWidth / viewport.width;
  const spans = mergePageText(pageSpans.get(page) ?? [], scannedSpans.get(page) ?? []);
  guideText = spans.map(({ left, top, width, height }) => ({
    left: left * scale, top: top * scale, width: width * scale, height: height * scale,
  }));
}

/**
 * Refresh field guidance from positioned text, keeping already verified labels.
 * @param {object} viewport - The active page at scale 1.
 * @param {object[]} spans - Printed PDF.js spans with optional OCR additions.
 */
function updatePageContext(viewport, spans) {
  const boxes = new Map(fields.map(field => [field.id, fieldBox(viewport, field.rect)]));
  const captions = findPrintedLabels(fields, boxes, spans);
  for (const [field, caption] of findIRS1040Labels(fields, boxes, spans)) captions.set(field, caption);
  for (const [field, caption] of findW9SDateLabels(fields, spans)) captions.set(field, caption);
  for (const [field, caption] of captions) {
    if (!printedLabels.has(field)) printedLabels.set(field, caption);
  }
  for (const [field, fragments] of findPrintedEvidence(fields, boxes, spans)) printedEvidence.set(field, fragments);
  const context = readFormContext(outsidePrintedSpans(fields, boxes, spans), viewport.height);
  if (page.pageNumber === 1) {
    // Preserve the identity used for an in-flight or cached form summary.
    formContext ??= {};
    formContext.title ??= context.title;
    formContext.instructions ??= context.instructions;
  }
  for (const field of fields) {
    const section = context.sections.findLast(entry => entry.top < boxes.get(field.id).top);
    if (section && !fieldSections.has(field)) fieldSections.set(field, section.text);
  }
  refreshFieldPresentation();
  if (captions.size) {
    refreshFieldList();
    refreshFieldNavigation();
  }
}

/**
 * Keep each text source independent for Nano's spatial comparison.
 * @param {WeakMap} output - The source-specific candidates indexed by widget.
 * @param {object} viewport - The page at scale 1.
 * @param {object[]} spans - Text recovered by one engine.
 */
function storeCandidates(output, viewport, spans) {
  const boxes = new Map(fields.map(field => [field.id, fieldBox(viewport, field.rect)]));
  for (const [field, candidates] of findPrintedCandidates(fields, boxes, spans)) output.set(field, candidates);
}

/**
 * Use recognized page text to fill gaps in captions and supporting context.
 * @param {object} sourcePage - The page that Tesseract scanned.
 * @param {object[]} spans - OCR spans in PDF page coordinates.
 * @returns {boolean} Whether OCR added text to the guide's obstacle map.
 */
function applyOcrText(sourcePage, spans) {
  if (sourcePage !== page) return false;
  const viewport = page.getViewport({ scale: 1 });
  const boxes = new Map(fields.map(field => [field.id, fieldBox(viewport, field.rect)]));
  const printed = outsidePrintedSpans(fields, boxes, spans);
  scannedSpans.set(sourcePage, printed);
  storeCandidates(ocrCandidates, viewport, printed);
  refreshGuideText(viewport);
  positionGuide();
  const original = pageSpans.get(page) ?? [];
  const combined = mergePageText(original, printed);
  if (combined.length === original.length) return false;
  updatePageContext(viewport, combined);
  refreshPageNaming();
  return true;
}

/**
 * Add a hit target for a widget on the rendered page.
 * @param {object} field - The detected widget.
 * @param {number} index - Zero-based widget index on the displayed page.
 * @returns {HTMLButtonElement} Positioned field button.
 */
function makeHotspot(field, index) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "hotspot";
  button.dataset.field = field.id;
  navigation.markRuleError(button);
  button.setAttribute("data-nano-active", String(nanoActive.has(field)));
  button.setAttribute("aria-label", describeField(field, page.pageNumber, index + 1).option);

  // Convert from PDF coordinates before placing the button over the canvas.
  const box = guideBoxes.get(field.id);
  for (const [name, value] of Object.entries(box)) button.style[name] = value + "px";
  /** Select a PDF widget from a click or keyboard focus. */
  function activate() {
    if (!busy) {
      selectField(field);
      revealActiveField();
    }
  }
  button.addEventListener("click", () => {
    if (!busy) void selectLocation({ page: page.pageNumber, field });
  });
  button.addEventListener("focus", activate);
  return button;
}

/**
 * Select a widget and populate its editor.
 * @param {object|undefined} field - The widget to select, if available.
 */
function selectField(field) {
  if (field && field === active) return;
  rememberDraft();
  active = field;
  ui["assist-panel"].scrollTop = 0;
  const type = field && canFill ? editorType(field) : "unsupported";
  ui.editor.hidden = type === "unsupported";
  ui["text-control"].hidden = type !== "text";
  ui["checkbox-control"].hidden = type !== "checkbox";
  ui["field-list"].value = field?.id ?? "";
  ui["field-picker"].hidden = !fields.length;
  const requesterSelected = type === "text" && isRequesterField(field);
  const translationSelected = type === "text" && !requesterSelected && supportsTranslation(field);

  // Restore a local draft or use the applied PDF value on first visit.
  if (type === "text") {
    ui.answer.value = drafts.get(field) ?? fieldValue(pdf, field);
    if (field.maxLen) ui.answer.maxLength = field.maxLen;
    else ui.answer.removeAttribute("maxlength");
    ui.answer.rows = translationSelected ? 5 : field.multiLine ? 4 : 2;
  }
  if (type === "checkbox") ui.checked.checked = drafts.get(field) ?? fieldValue(pdf, field);
  requester.select(requesterSelected ? field : undefined);
  refreshFieldPresentation();
  const unsupported = field?.fieldType === "Sig"
    ? "To sign, download a PDF copy and open it in a viewer that supports signatures."
    : "This field can be located but cannot be edited here.";
  message(ui["field-status"], field ? type === "unsupported" ? unsupported : "" : "No interactive fields on this page.");
  refreshHighlight();
  refreshFieldNavigation();
}

/**
 * Scroll the document pane to a field without changing the current editor.
 * @param {object|undefined} field - The widget to reveal.
 */
function revealField(field) {
  const box = guideBoxes.get(field?.id);
  if (!box) return;
  const viewport = ui["pdf-scroll"];
  const windowBox = viewport.getBoundingClientRect();
  const visibleTop = windowBox.top + viewport.clientTop;
  const top = ui.paper.getBoundingClientRect().top + box.top;
  const bottom = top + box.height;

  // Keep both edges visible, reducing the label margin when the widget nearly fills the pane.
  const margin = Math.min(38, Math.max(0, (viewport.clientHeight - box.height) / 2));
  const minimum = Math.min(12, margin);
  if (top < visibleTop + minimum || bottom > visibleTop + viewport.clientHeight - minimum) {
    viewport.scrollTop += top - visibleTop - margin;
  }
  positionGuide();
}

/** Reveal the currently selected widget. */
function revealActiveField() {
  revealField(active);
}

/** Mark the selected hotspot and redraw its connector. */
function refreshHighlight() {
  for (const button of ui.hotspots.children) {
    button.setAttribute("aria-pressed", String(button.dataset.field === active?.id));
  }
  positionGuide();
}

/** Draw a short guide from the help panel to the selected widget. */
function positionGuide() {
  cancelAnimationFrame(guideFrame);
  guideFrame = requestAnimationFrame(() => {
    const button = ui.hotspots.querySelector("[aria-pressed=true]");
    if (!button || !ui.paper.classList.contains("focus") || !splitWorkspace.matches) {
      ui.guide.removeAttribute("d");
      return;
    }

    // Route the in-page segment around other fields and their printed labels.
    const origin = ui.connector.getBoundingClientRect();
    const panel = ui["assist-panel"].getBoundingClientRect();
    const board = ui.paper.getBoundingClientRect();
    const viewport = ui["pdf-scroll"];
    const scrollport = viewport.getBoundingClientRect();
    const target = guideBoxes.get(active.id);
    const neighbors = [...guideBoxes.values()].filter(box => box !== target);
    // The guide uses right-edge coordinates, so reflect the page for the left-hand editor.
    const reflect = box => ({ ...box, left: board.width - box.left - box.width });
    const visible = {
      left: board.right - scrollport.left - viewport.clientLeft - viewport.clientWidth,
      right: board.right - scrollport.left - viewport.clientLeft,
      top: scrollport.top + viewport.clientTop - board.top,
      bottom: scrollport.top + viewport.clientTop + viewport.clientHeight - board.top,
    };
    const route = target && guideRoute(reflect(target), [...neighbors, ...guideText].map(reflect), board.width, board.height, visible);
    if (!route) {
      ui.guide.removeAttribute("d");
      return;
    }

    // Keep the smooth bend in the gutter and finish perpendicular to the field edge.
    const x1 = panel.right - origin.left;
    const y1 = panel.top + 34 - origin.top;
    const entry = board.right - origin.left - route[0].x;
    const y2 = board.top - origin.top + route[0].y;
    const mid = (entry + x1) / 2;
    const finish = route.slice(1).map(point =>
      `L ${board.right - origin.left - point.x} ${board.top - origin.top + point.y}`).join(" ");
    ui.guide.setAttribute("d", `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${entry} ${y2} ${finish}`);
  });
}

/**
 * Open a PDF page and optionally select a widget on it.
 * @param {number} number - One-based page number.
 * @param {object|undefined} field - Widget selected through a field card.
 */
async function navigate(number, field) {
  if (busy || !pdf || number < 1 || number > pdf.numPages) return;
  setBusy(true);
  try {
    await showPage(number, field);
  } catch {
    status("Could not render the page.", true);
    return;
  } finally {
    setBusy(false);
  }
  if (active) focusFieldEditor();
}

/**
 * Follow a nearby field card or an entry in the review dialog.
 * @param {object} location - Destination page number and widget.
 */
async function selectLocation({ page: number, field }) {
  if (busy || !field) return;
  if (number !== page?.pageNumber) return navigate(number, field);
  selectField(field);
  revealActiveField();
  focusFieldEditor();
}

/** Move focus to the selected field once its editor is enabled. */
function focusFieldEditor() {
  // Start at the draft when translation is available, or at the PDF answer otherwise.
  let control = ui.heading;
  if (!ui.editor.hidden) {
    if (!ui["checkbox-control"].hidden) control = ui.checked;
    else control = ui["declaration-panel"].hidden ? ui.answer : ui["declaration-source"];
  }
  // Dismiss any open keyboard before refocusing a textarea reused by the next field.
  if (touchInput.matches && control instanceof HTMLTextAreaElement && control.inputMode !== "none") {
    if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
    control.inputMode = "none";
  }
  control.focus({ preventScroll: splitWorkspace.matches });
}

/**
 * Let a direct tap open the touch keyboard while preserving the caret placed by the tap.
 * @param {MouseEvent} event - Activation of one of the field textareas.
 */
function enableTextKeyboard(event) {
  const control = event.currentTarget;
  if (control.inputMode !== "none") return;
  const { selectionStart, selectionEnd, selectionDirection } = control;

  // Re-enter the input within the tap so the browser reads its restored keyboard mode.
  control.removeAttribute("inputmode");
  if (document.activeElement === control) control.blur();
  control.focus({ preventScroll: true });
  control.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
}

/**
 * Apply the displayed editor value and update the preview.
 * @param {SubmitEvent} event - The form submission.
 */
async function saveField(event) {
  event.preventDefault();
  if (busy || !active || !canFill || !requester.canApply()) return;
  const field = active;
  const value = editorValue(field);
  if (!declaration.canApply(field, value)) return;
  if (value === "" && value === fieldValue(pdf, field)) {
    message(ui["field-status"], "No changes to apply.");
    return;
  }
  setBusy(true);
  try {
    applyValue(pdf, field, value, pageFields.flat());
    drafts.delete(field);
    await paintPage();
  } catch (error) {
    const limitMessage = "The answer exceeds the field's character limit.";
    message(ui["field-status"], error.message === limitMessage ? limitMessage : "Could not apply the answer.");
    return;
  } finally {
    setBusy(false);
  }
  // Reuse field navigation after the saved preview is ready, including across page breaks.
  await navigation.goToNextEditable();
  if (active === field) message(ui["field-status"], "Applied to the PDF preview.");
}

/** Download an interactive copy of the edited PDF. */
async function downloadPdf() {
  if (busy || !pdf || !canFill) return;
  setBusy(true);
  try {
    const bytes = await pdf.saveDocument();

    // The browser receives the edited document directly from memory.
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName.replace(/\.pdf$/i, "") + "-filled.pdf";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
    if (ui.status.classList.contains("error")) status("");
    showToast("PDF copy ready. Only applied answers are included.");
  } catch {
    status("Could not save the PDF.", true);
  } finally {
    setBusy(false);
  }
}

/** Open the selected file from the project samples. */
function openSample() {
  const name = ui.samples.value;
  if (name) openPdf({ url: "/samples/" + encodeURIComponent(name) }, name);
}

/**
 * Switch the entire interface while preserving in-memory PDF edits.
 * @param {"en"|"es"} language - Interface language to display.
 */
function showLanguage(language) {
  ui.language.value = language;
  copy.setLanguage(language);
  document.documentElement.lang = language;
  document.title = t("Form Bridge — PDF workspace");
  localizeAria();
  ui.canvas.setAttribute("aria-label", t("Original PDF page"));

  // Redraw only the labels and hints. Keep the PDF, input values, and scroll in place.
  refreshFieldList();
  refreshFieldPresentation();
  declaration.refreshLocale();
  refreshFieldNavigation();
  refreshPageNaming();
  pageOcr.refresh();
}

/** Set Spanish on first visit, honoring a previously selected interface language. */
function initialLanguage() {
  try {
    return localStorage.getItem("form-bridge-language") === "en" ? "en" : "es";
  } catch {
    return "es";
  }
}

// Route each input to the same field model and renderer.
ui.language.addEventListener("change", () => {
  const language = ui.language.value === "en" ? "en" : "es";
  showLanguage(language);
  try {
    localStorage.setItem("form-bridge-language", language);
  } catch {
    // Keep language switching available when browser settings disable storage.
  }
});
ui.samples.addEventListener("change", openSample);
ui.file.addEventListener("change", async () => {
  const file = ui.file.files[0];
  if (!file || busy) return;
  setBusy(true);
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    ui.samples.selectedIndex = -1;
    await openPdf({ data }, file.name);
  } catch {
    status("Could not read the file.", true);
    setBusy(false);
  } finally {
    ui.file.value = "";
  }
});
ui["field-list"].addEventListener("change", () => {
  void selectLocation({ page: page?.pageNumber, field: fields.find(field => field.id === ui["field-list"].value) });
});
ui["previous-page"].addEventListener("click", () => navigate(page.pageNumber - 1));
ui["next-page"].addEventListener("click", () => navigate(page.pageNumber + 1));
ui["pdf-scroll"].addEventListener("scroll", positionGuide, { passive: true });
attachPreviewDrag(ui["pdf-scroll"]);
ui["show-active-nano-group"].addEventListener("click", () => revealField(nanoGroups.get("page-names")?.[0]));
// Once focus leaves an editor, ordinary taps and keyboard navigation use its default input mode.
for (const control of [ui.answer, ui["declaration-source"]]) {
  control.addEventListener("click", enableTextKeyboard);
  control.addEventListener("blur", () => control.removeAttribute("inputmode"));
}
ui.answer.addEventListener("input", refreshFieldNavigation);
ui.answer.addEventListener("draftchange", refreshFieldNavigation);
ui.checked.addEventListener("change", refreshFieldNavigation);
ui.editor.addEventListener("submit", saveField);
ui["field-info"].addEventListener("click", () => ui["uploaded-field-help"].showModal());
ui["close-field-info"].addEventListener("click", () => ui["uploaded-field-help"].close());
ui.download.addEventListener("click", () => {
  if (!navigation.openReview()) void downloadPdf();
});
ui["review-download"].addEventListener("click", () => {
  if (ui["review-download"].disabled) return;
  navigation.closeReview();
  void downloadPdf();
});
ui.focus.addEventListener("click", () => {
  ui.focus.setAttribute("aria-pressed", String(ui.paper.classList.toggle("focus")));
  positionGuide();
});

// Refit fields when either dimension of the document pane changes.
new ResizeObserver(() => {
  if (!busy && page && paintedWidth !== previewWidth(page.getViewport({ scale: 1 }))) {
    paintPage().catch(() => status("Could not resize the page.", true));
  }
  positionGuide();
}).observe(ui["pdf-scroll"]);
showLanguage(initialLanguage());
openSample();
