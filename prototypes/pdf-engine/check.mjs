import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  applyValue, editorType, fieldBox, fieldMeasurementFont, fieldValue, multilineTextFits, readFields, sortFieldsVisually, supportsTranslation,
} from "./fields.mjs";
import { guideRoute, textBoxes } from "./guide.mjs";
import { formatRequester, sample } from "../nano/field-assistance.mjs";
import { sampleTextEs } from "../nano/declaration-assistance.mjs";
import { mountNanoConversation, mountNanoToasts, nanoActivityEvent, nanoConversationEvent } from "../nano/nano-feedback.mjs";
import { createDeclarationPanel } from "./declaration-panel.mjs";
import { findPrintedEvidence, findPrintedLabels, findW9SDateLabels, isVaForm, outsidePrintedSpans, pdfFieldTitle, readableFieldLabel, spanishGuidance } from "./field-guidance.mjs";
import { readFormContext, verifiedFormSummary } from "./form-context.mjs";
import { shortFieldLabel } from "./form-navigation.mjs";
import { collectPdfRuleFields, createFormValidation, evaluatePdfRule, validateForm } from "./form-validation.mjs";
import { formReviewBatches, parseFormReview } from "../nano/form-review.mjs";
import { parsePdfRules, pdfRuleRequests } from "../nano/pdf-rules.mjs";
import { createCopy } from "./localization.mjs";
import { isMC030, mc030Guidance } from "./mc030-fields.mjs";
import { findIRS1040Labels } from "./irs1040-fields.mjs";
import { createPageNamePanel, groupPageTargets } from "./page-name-panel.mjs";
import { parsePageOrder } from "../nano/page-naming.mjs";
import { createOcrPanel, mergePageText } from "./page-ocr.mjs";
import { createRequesterPanel } from "./requester-panel.mjs";
import { createUploadedFieldPanel } from "./uploaded-field-panel.mjs";
import { serve } from "./server.mjs";

const samples = new URL("../../docs/pdf-samples/", import.meta.url);
const fonts = fileURLToPath(new URL("./node_modules/pdfjs-dist/standard_fonts/", import.meta.url));
const output = process.env.FORM_BRIDGE_CHECK_OUTPUT;
const vaSample = "03-intermediate-va-21-4138.pdf";
const mcSample = "02-intermediate-ca-mc030.pdf";
const irsSample = "04-advanced-irs-1040.pdf";

/** Check the versioned HTTP route used by a startup import before PDF.js can run. */
async function checkReviewStartupAsset() {
  const { version } = JSON.parse(await readFile(new URL("./package.json", import.meta.url), "utf8"));
  const validationUrl = new URL(`/app/${version}/viewer/form-validation.mjs`, "http://localhost");
  const url = new URL("../nano/form-review.mjs", validationUrl).pathname;
  const response = {
    setHeader() {},
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
      return this;
    },
    end(body) { this.body = body; },
  };
  await serve({ method: "GET", url }, response);
  assert.equal(response.status, 200, url);
  assert.equal(response.headers["Content-Type"], "text/javascript");
  assert.match(response.body.toString(), /export function parseFormReview/u);
}
const cases = [
  [sample.pdfFile, 13],
  [mcSample, 32, "Times New Roman"],
  [vaSample, 33, "Courier New"],
  [irsSample, 199],
  ["05-advanced-gsa-sf1199a.pdf", 213],
];

/**
 * Make a review entry independently of a browser render.
 * @param {object} field - The widget's fixture metadata.
 * @param {string|boolean} saved - The value that will actually export.
 * @param {number} page - The widget's one-based page.
 * @returns {object} A navigation record for validation.
 */
function validationEntry(field, saved = "", page = 1) {
  return { field: { fieldName: field.id, fieldType: "Tx", ...field }, title: field.id, saved, page,
    editable: true, filled: Boolean(typeof saved === "string" ? saved.trim() : saved) };
}

/** Verify full-form rules, using applied answers and the PDF's actual format conventions. */
function checkFormRules() {
  const required = validationEntry({ id: "required", required: true }, "   ");
  const missingDate = validationEntry({ id: "missing-date", required: true, alternativeText: "Fecha (DD/MM/AAAA)" }, "", 2);
  const leap = validationEntry({ id: "leap", actions: { Format: ['AFDate_FormatEx("mm/dd/yyyy");'] } }, "02/29/2024", 2);
  const invalidDate = validationEntry({ id: "invalid-date" }, "29/02/2023", 3);
  const flexibleDate = validationEntry({ id: "two-formats", alternativeText: "DD/MM/YYYY or MM-DD-YYYY" }, "12-31-2024", 3);
  const ordinaryDate = validationEntry({ id: "ordinary-date", alternativeText: "Date" }, "March 3, 2026");
  const part = (name, digits, value) => validationEntry({ id: name, alternativeText: `Date signed. Enter ${digits} digit ${name}.` }, value);
  const month = part("month", 2, "02");
  const day = part("day", 2, "29");
  const year = part("year", 4, "");
  const unchecked = validationEntry({ id: "first", fieldName: "choice", fieldType: "Btn", required: true }, false);
  const checked = validationEntry({ id: "second", fieldName: "choice", fieldType: "Btn", required: true }, true);
  const sources = new Map([[invalidDate.field, ["Enter the date as DD/MM/AAAA"]]]);

  // An unapplied draft does not satisfy a missing requirement in the exported PDF.
  required.preview = "Draft response";
  const issues = validateForm([
    required, missingDate, leap, invalidDate, flexibleDate, ordinaryDate, month, day, year, unchecked, checked,
  ], sources);
  assert.deepEqual(issues.map(({ entry, format, width }) => [entry.field.id, format || width]), [
    ["required", undefined], ["missing-date", "DD/MM/YYYY"], ["invalid-date", "DD/MM/YYYY"], ["year", 4],
  ]);
  year.saved = "2023";
  year.filled = true;
  assert.equal(validateForm([month, day, year], sources)[0].entry, day);
}

/** Verify that only a known widget and a verbatim source can yield a Nano suggestion. */
function checkFormReviewEvidence() {
  const target = { id: "address", value: "Sample Street, Spain", sources: ["Enter your address in the destination country."] };
  const warning = { id: target.id, evidence: "address in the destination country", message: "Comprueba el país de la dirección." };
  const name = { id: "32R", value: "asdf", sources: ["Name", "Name of Dependent"] };
  const results = parseFormReview(JSON.stringify({ warnings: [
    { ...warning, id: "invented" }, { ...warning, evidence: "address in your home country" }, warning, warning,
    { ...warning, id: name.id, evidence: "Name" }, { ...warning, id: name.id, evidence: "Name of Dependent" },
  ] }), [target, name]);
  assert.deepEqual(results, [{ id: target.id, message: warning.message }]);
  const large = Array.from({ length: 25 }, (_, index) => ({ ...target, id: String(index) }));
  assert.deepEqual(formReviewBatches(large).flat(), large);
  assert.ok(formReviewBatches(large).every(batch => batch.length <= 10));

  // A model can miscount a valid answer even when it cites the true limit.
  const label = "7. E-MAIL ADDRESS (Optional). Line 1 of 2. 20 characters max.";
  const email = { id: "162R", value: "tet@example.com", sources: [label] };
  const [[sent]] = formReviewBatches([email, { ...target, sources: [target.sources[0] + " Maximum of 40 characters."] }]);
  assert.equal(sent.value.length, 15);
  assert.ok(sent.sources.every(source => !source.includes("20 characters")));
  const [[withContext]] = formReviewBatches([{ ...target, sources: [target.sources[0] + " Maximum of 40 characters."] }]);
  assert.deepEqual(withContext.sources, target.sources);
  const falseLength = { id: email.id, evidence: label, message: "The email address exceeds the maximum length of 20 characters. Please shorten the email address." };
  const resultsWithLength = parseFormReview(JSON.stringify({ warnings: [
    falseLength,
    { ...warning, message: "This answer is too long." },
    warning,
  ] }), [email, target]);
  assert.deepEqual(resultsWithLength, [{ id: target.id, message: warning.message }]);
  const limited = validationEntry({ id: email.id, alternativeText: label }, email.value);
  assert.deepEqual(validateForm([limited], new Map()), []);
  limited.saved = "long-name@example.com";
  assert.deepEqual(validateForm([limited], new Map()).map(({ key, width }) => [key, width]),
    [["Enter no more than {0} characters.", 20]]);
}

/**
 * Load the PDF with the same AcroForm mode and font assets as the browser.
 * @param {Uint8Array} bytes - Serialized PDF bytes.
 * @returns {object} The PDF.js loading task.
 */
function loadPdf(bytes) {
  return getDocument({ data: new Uint8Array(bytes), enableXfa: false, standardFontDataUrl: fonts });
}

/** Exercise cited proposals with a field caption and a general instructions section in two real PDFs. */
async function checkPdfRuleSources() {
  const fixtures = [
    {
      file: vaSample, page: 1, label: "E-Mail Address", kind: "email", quote: "E-MAIL ADDRESS (Optional)",
    },
    {
      file: sample.pdfFile, page: 1, label: "Social Security Number", kind: "advisory",
      quote: "will be required to have a social security number (SSN) that is valid for work",
    },
  ];
  for (const { file, page, label, kind, quote } of fixtures) {
    const task = loadPdf(await readFile(new URL(file, samples)));
    try {
      const document = await task.promise;
      const sourcePage = await document.getPage(page);
      const widgets = await readFields(sourcePage);
      const viewport = sourcePage.getViewport({ scale: 1 });
      const boxes = new Map(widgets.map(field => [field.id, fieldBox(viewport, field.rect)]));
      const spans = outsidePrintedSpans(widgets, boxes, textBoxes(viewport, await sourcePage.getTextContent()));
      const text = spans.map(span => span.text).join(" ");
      const emailWidgets = widgets.filter(field => /E-MAIL ADDRESS.*Line [12] of 2/iu.test(field.alternativeText ?? ""));
      const entries = emailWidgets.map((field, index) => validationEntry(field, index ? "gg" : "ff", page));
      const { fields, local } = entries.length ? collectPdfRuleFields(entries, new Map())
        : { fields: [{ id: "field", labels: [label] }], local: new Map() };
      assert.equal(fields.length, 1);
      const [{ id: fieldId }] = fields;
      const sources = pdfRuleRequests([{ page, text }], fields);
      const source = sources.find(chunk => chunk.text.includes(quote) && chunk.fields.length);
      assert.ok(source, quote);
      const result = JSON.stringify({ rules: [{ fieldId, kind, quote }, { fieldId, kind, quote: "Invented rule" }] });
      const [rule, extra] = parsePdfRules(result, source, fields);
      assert.deepEqual(rule, { fieldId, kind, quote, page });
      assert.equal(extra, undefined);
      const entry = local.get(fieldId) ?? validationEntry({ id: fieldId }, "ffgg");
      if (kind === "email") {
        assert.equal(emailWidgets.length, 2);
        assert.equal(entry.saved, "ffgg");
        assert.equal(evaluatePdfRule(rule, entry).warning, "Enter a valid email address.");
        for (const saved of ["", "ana@example.com"]) {
          assert.deepEqual(evaluatePdfRule(rule, { ...entry, saved }), { checked: true, warning: undefined });
        }
      } else {
        assert.deepEqual(evaluatePdfRule(rule, entry), {});
      }
    } finally {
      await task.destroy();
    }
  }
}

/** Exercise the VA form's real metadata and reconcile a cited date with its three widgets. */
async function checkVaValidationCoverage() {
  const task = loadPdf(await readFile(new URL(vaSample, samples)));
  try {
    const document = await task.promise;
    const values = new Map([
      ["148R", "8"], ["150R", "123"], ["151R", "aa"], ["153R", "1234"], ["154R", "02"], ["155R", "29"], ["156R", "2023"],
      ["157R", "abc"], ["158R", "123"], ["169R", "12ABC"], ["177R", "01"], ["178R", "15"],
    ]);
    const entries = [];
    for (const page of [1, 2]) {
      const widgets = await readFields(await document.getPage(page));
      entries.push(...widgets.filter(field => editorType(field) === "text")
        .map(field => validationEntry(field, values.get(field.id), page)));
    }
    const issues = new Map(validateForm(entries, new Map()).map(({ entry, key }) => [entry.field.id, key]));
    for (const id of ["151R", "152R", "153R", "157R", "159R", "160R", "169R"]) {
      assert.equal(issues.get(id), "Enter exactly {0} digits.", id);
    }
    assert.equal(issues.get("148R"), "Enter one letter for the middle initial.");
    assert.equal(issues.get("155R"), "Check that this calendar date exists.");
    assert.equal(issues.get("143R"), "Enter {0} digits for this part of the date.");
    assert.ok(!issues.has("170R"), "An empty ZIP extension must remain optional.");
    assert.ok(!issues.has("161R"), "An empty international number must remain optional.");

    // A date format cited by the model binds to the grouped birth date rather than one box.
    entries.find(entry => entry.field.id === "154R").title = "Veteran's date of birth · Month";
    const { fields, local } = collectPdfRuleFields(entries, new Map());
    assert.equal(local.get("154R").title, "Veteran's date of birth");
    const quote = "VETERAN'S DATE OF BIRTH (MM/DD/YYYY)";
    const [source] = pdfRuleRequests([{ page: 1, text: quote }], fields);
    assert.deepEqual(source.fields.map(field => field.id), ["154R"]);
    const [rule] = parsePdfRules(JSON.stringify({ rules: [{ fieldId: "154R", kind: "date", quote }] }), source, fields);
    assert.equal(evaluatePdfRule(rule, local.get("154R")).warning, "Enter a valid date in {0} format.");
    const corrected = entries.map(entry => entry.field.id === "156R" ? { ...entry, saved: "2024" } : entry);
    assert.equal(evaluatePdfRule(rule, collectPdfRuleFields(corrected, new Map()).local.get("154R")).warning, undefined);
  } finally {
    await task.destroy();
  }
}

/**
 * Collect widgets and verify that their rectangles map to the rendered page.
 * @param {object} pdf - A loaded PDF.js document.
 * @returns {Promise<object[]>} Positioned widget records.
 */
async function inspect(pdf) {
  const fields = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    // Use the same PDF.js conversion as the browser's overlay.
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: 1.25 });
    for (const field of await readFields(page)) {
      const box = fieldBox(viewport, field.rect);
      assert.ok(Object.values(box).every(Number.isFinite));
      assert.ok(box.width > 0 && box.height > 0);
      fields.push({ field, number, box });
    }
  }
  return fields;
}

/**
 * Check the requester and date connectors at widths used by the desktop layout.
 * @param {object} page - The first page of the real W-9S.
 */
async function checkW9SGuide(page) {
  const fields = await readFields(page);
  const content = await page.getTextContent();
  const base = page.getViewport({ scale: 1 });
  const spans = textBoxes(base, content);
  const boxes = new Map(fields.map(field => [field.id, fieldBox(base, field.rect)]));
  const labels = findPrintedLabels(fields, boxes, spans);
  const dates = findW9SDateLabels(fields, spans);
  // Every widget can be identified locally, including the three date boxes and the requester panel.
  assert.equal(labels.size + dates.size + 1, fields.length);
  assert.equal(labels.get(fields[1]).titles.es, "Número de identificación del contribuyente");
  assert.equal(dates.get(fields[7]).titles.es, "Fecha de firma · Casilla 1");
  assert.equal(dates.get(fields[9]).titles.es, "Fecha de firma · Casilla 3");
  const privateText = { left: 50, top: 116, width: 90, height: 10, text: "Private filled value" };
  const printed = outsidePrintedSpans(fields, boxes, [...spans, privateText]);
  const context = readFormContext(printed, base.height);
  assert.equal(printed.includes(privateText), false);
  assert.match(context.title, /Taxpayer Identification Number and Certification$/u);
  assert.match(verifiedFormSummary(context.title, "es"), /identificación fiscal del estudiante o prestatario/u);
  assert.equal(labels.get(fields[4]).helpByLanguage.es, "Escribe el nombre de la ciudad.");
  assert.match(context.sections[0].text, /^Part I Student or Borrower Identification/u);
  for (const scale of [.84, 1.26, 1.38]) {
    // Both fields have right-hand neighbors and need a perpendicular arrival.
    const viewport = page.getViewport({ scale });
    const boxes = new Map(fields.map(field => [field.fieldName, fieldBox(viewport, field.rect)]));
    const text = textBoxes(viewport, content);
    for (const name of [sample.widgetName, "topmostSubform[0].Page1[0].f1_08[0]"]) {
      const target = boxes.get(name);
      const neighbors = [...boxes.values()].filter(box => box !== target);
      const route = guideRoute(target, [...neighbors, ...text], viewport.width, viewport.height);
      assert.equal(route?.length, 3, "connector detours around the fields to its right");
      const [, bend, tip] = route;
      assert.equal(tip.x, bend.x, "tip approaches vertically");
      assert.ok(tip.x > target.left && tip.x < target.left + target.width);
      assert.ok(tip.y === target.top - 1 || tip.y === target.top + target.height + 1);
    }
  }
}

/**
 * Create the subset of DOM control behavior used by the panel event handlers.
 * @param {string[]} ids - Control IDs used in the panel.
 * @returns {object} Event-capable stand-ins for the controls.
 */
function controls(ids) {
  return Object.fromEntries(ids.map(id => [
    id, Object.assign(new EventTarget(), { value: "", hidden: true, disabled: true, focus() {}, setAttribute() {} }),
  ]));
}

/** Keep the modal open through completion and cancellation until either close button is pressed. */
function checkNanoConversation() {
  const ui = controls(["nano-conversation", "nano-conversation-close", "nano-conversation-close-icon"]);
  const dialog = ui["nano-conversation"];
  Object.assign(dialog, { open: false, showModal() { this.open = true; }, close() {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  } });
  /** Create a minimal node for transcript content. */
  function element() {
    return { children: [], dataset: {}, append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; }, setAttribute() {}, remove() {} };
  }
  const transcript = ui["nano-transcript"] = element();
  for (const id of ["inference-source", "inference-source-label", "nano-conversation-title", "inference-location"]) {
    ui[id] = element();
  }
  const bus = new EventTarget();
  const originalDocument = globalThis.document;
  const originalAddEventListener = globalThis.addEventListener;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (...args) => originalSetTimeout(...args).unref();
  globalThis.document = { createElement: element };
  globalThis.addEventListener = bus.addEventListener.bind(bus);
  /** @param {object} detail - A model event for one exchange. */
  function send(detail) {
    bus.dispatchEvent(new CustomEvent(nanoConversationEvent, { detail }));
  }
  try {
    mountNanoConversation(ui, createCopy("es").t);
    const operation = {};
    const prompt = [{ text: "<b>Literal prompt</b>" }, { inlineData: { mimeType: "image/png", data: "AA==" } }];
    send({ id: 1, operation, phase: "started", prompt });
    assert.equal(ui["inference-source"].dataset.provider, "nano");
    const [request, response] = transcript.children[0].children;
    assert.equal(request.children[1].textContent, "<b>Literal prompt</b>");
    assert.equal(request.children[2].src, "data:image/png;base64,AA==");
    send({ id: 1, operation, phase: "partial", response: "Actual " });
    assert.equal(response.children[1].textContent, "Actual ");
    send({ id: 1, operation, phase: "completed", response: "Actual response" });
    assert.equal(response.children[1].textContent, "Actual response");
    assert.equal(dialog.dispatchEvent(new Event("cancel", { cancelable: true })), false);
    assert.equal(dialog.open, true);
    ui["nano-conversation-close"].dispatchEvent(new Event("click"));
    send({ id: 2, operation, phase: "started", prompt });
    assert.equal(dialog.open, false);
    assert.equal(transcript.children.length, 0);
    send({ id: 3, operation: {}, phase: "started", provider: "firebase", prompt });
    assert.equal(dialog.open, true);
    assert.equal(ui["inference-source"].dataset.provider, "firebase");
    assert.match(ui["inference-location"].textContent, /App Check verificado/u);
    assert.equal(transcript.children[0].children[1].children[0].textContent, "Firebase → Form Bridge");

    // Start the notification's display time only once the modal no longer covers it.
    const toasts = element();
    const notice = mountNanoToasts(toasts, createCopy("es").t);
    notice("Firebase organized the fields to guide you through the form.", "completed", "page-order", dialog);
    assert.equal(toasts.children.length, 0);
    ui["nano-conversation-close-icon"].dispatchEvent(new Event("click"));
    assert.equal(dialog.open, false);
    assert.equal(toasts.children[0].children[1].textContent, "Firebase organizó los campos para guiarte por el formulario.");
    dialog.dispatchEvent(new Event("close"));
    assert.equal(toasts.children.length, 1);
    notice("Nano organized the fields to guide you through the form.", "completed", "page-order", dialog);
    assert.equal(toasts.children[1].children[1].textContent, "Nano organizó los campos para guiarte por el formulario.");

    // Explain the arrow only when the scan contributed text to the route.
    for (const addedGuideText of [false, true]) {
      const detail = { id: Symbol(), action: "ocr", phase: "completed", addedGuideText };
      bus.dispatchEvent(new CustomEvent(nanoActivityEvent, { detail }));
      const message = toasts.children.at(-1).children[1].textContent;
      assert.match(message, /^Tesseract terminó de leer la página\./u);
      assert.equal(message.includes("la flecha esquive los rótulos"), addedGuideText);
    }
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    if (originalDocument) globalThis.document = originalDocument;
    else delete globalThis.document;
    if (originalAddEventListener) globalThis.addEventListener = originalAddEventListener;
    else delete globalThis.addEventListener;
  }
}

/** Exercise the dialog's warnings, navigation, local model, and cancellation without a live model. */
async function checkFormValidationControls() {
  const ui = controls(["review-nano", "review-download", "validation-status", "validation-nano-status",
    "validation-warnings", "validation-nano-warnings", "extract-pdf-rules", "pdf-rules-status"]);
  const address = validationEntry({ id: "address", alternativeText: "Enter your address in the destination country." }, "Sample Street, Spain", 2);
  const password = validationEntry({ id: "password", alternativeText: "Password", password: true }, "exclude me");
  const date = validationEntry({ id: "date", required: true, alternativeText: "Fecha (DD/MM/AAAA)" }, "", 3);
  const complete = Promise.withResolvers();
  const selected = [];
  let pendingSignal;
  let availability = "available";
  let cloudConfigured = true;
  let cloudCalls = 0;
  let extractionCalls = 0;
  let flagged = new Set();
  const rulePages = [{ page: 2, text: "7. E-Mail Address (Optional)" }];
  const cloudConfig = {};
  const previousDocument = globalThis.document;
  const previousConfirm = globalThis.confirm;

  /** Supply the event and child operations used by an alert's button. */
  function element() {
    return Object.assign(new EventTarget(), {
      children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
    });
  }
  ui["validation-warnings"] = element();
  ui["validation-nano-warnings"] = element();
  ui["pdf-rule-items"] = element();
  globalThis.document = { createElement: element };
  try {
    const review = createFormValidation(ui, entry => selected.push(entry), createCopy("es"), async () => new Map(), async () => ({
      deviceAvailability: async () => availability,
      hasCloudConfig: config => cloudConfigured && config === cloudConfig,
      async extractPdfRules(pages, fields, { config, onProgress }) {
        ++extractionCalls;
        assert.equal(config, cloudConfig);
        assert.deepEqual(pages, rulePages);
        assert.deepEqual(fields, [{ id: "email", labels: ["E-Mail Address (Optional)"] }]);
        onProgress(1, 1);
        return [rulePages[0].text.replace(/^7\. /u, ""), rulePages[0].text]
          .map(quote => ({ fieldId: "email", kind: "email", page: 2, quote }));
      },
      async reviewFormWithFirebase(fields, config, { language }) {
        ++cloudCalls;
        assert.equal(config, cloudConfig);
        assert.equal(language, "es");
        assert.deepEqual(fields.map(field => field.id), [address.field.id]);
        return [];
      },
      reviewFormOnDevice(fields, { signal, language, onProgress }) {
        // Scope the on-device request to applied, non-password text and check the user-facing locale.
        assert.deepEqual(fields.map(field => field.id), [address.field.id]);
        assert.equal(language, "es");
        pendingSignal = signal;
        onProgress(1, 1);
        return complete.promise;
      },
    }), async () => cloudConfig, async () => rulePages, invalid => { flagged = invalid; });
    review.allowDownload(true);
    const opening = review.open([address, password, date]);
    assert.equal(ui["review-download"].disabled, true);
    await opening;
    assert.equal(ui["review-download"].disabled, false);
    assert.equal(ui["review-nano"].textContent, "Revisar respuestas con Nano en este dispositivo");
    const dateWarning = ui["validation-warnings"].children[0].children[0];
    assert.match(dateWarning.children[1].textContent, /DD\/MM\/AAAA/u);
    dateWarning.dispatchEvent(new Event("click"));
    assert.deepEqual(selected, [date]);

    // Cancel the first request and make sure its late result cannot overwrite the next review.
    ui["review-nano"].dispatchEvent(new Event("click"));
    await setImmediate();
    assert.match(ui["validation-nano-status"].textContent, /1\/1/u);
    review.close();
    assert.equal(pendingSignal.aborted, true);
    await review.open([address, password, date]);
    complete.resolve([{ id: "address", message: "Comprueba el país de la dirección." }]);
    await setImmediate();
    assert.equal(ui["validation-nano-warnings"].children.length, 0);

    ui["review-nano"].dispatchEvent(new Event("click"));
    await setImmediate();
    const addressWarning = ui["validation-nano-warnings"].children[0].children[0];
    addressWarning.dispatchEvent(new Event("click"));
    assert.deepEqual(selected, [date, address]);

    // Firefox-style availability selects Firebase and requires a fresh confirmation before sending.
    availability = "unavailable";
    await review.open([address, password, date]);
    assert.equal(ui["review-nano"].textContent, "Revisar respuestas con Firebase");
    assert.equal(cloudCalls, 0);
    globalThis.confirm = prompt => {
      assert.match(prompt, /Firebase.*información personal/u);
      return false;
    };
    ui["review-nano"].dispatchEvent(new Event("click"));
    assert.equal(cloudCalls, 0);
    globalThis.confirm = () => true;
    ui["review-nano"].dispatchEvent(new Event("click"));
    await setImmediate();
    assert.equal(cloudCalls, 1);
    assert.match(ui["validation-nano-status"].textContent, /Firebase no detectó/u);
    cloudConfigured = false;
    await review.open([address, password, date]);
    assert.match(ui["validation-nano-status"].textContent, /La revisión con IA no está disponible/u);
    assert.equal(ui["review-nano"].disabled, true);
    assert.equal(ui["review-download"].disabled, false);
    assert.equal(ui["validation-warnings"].children.length, 1);
    // Applied answers with ordinary field labels still enable review for either provider.
    const labeled = [
      validationEntry({ id: "name", alternativeText: "First name" }, "asdf"),
      validationEntry({ id: "email", alternativeText: "E-Mail Address (Optional)" }, "ffgg"),
    ];
    cloudConfigured = true;
    await review.open(labeled);
    assert.equal(ui["review-nano"].disabled, false);
    assert.equal(ui["review-nano"].textContent, "Revisar respuestas con Firebase");
    availability = "available";
    await review.open(labeled);
    assert.equal(ui["review-nano"].disabled, false);
    assert.equal(ui["review-nano"].textContent, "Revisar respuestas con Nano en este dispositivo");

    // Cloud rule extraction sends only the printed source and performs the email check locally.
    availability = "unavailable";
    const pdf = {};
    review.updateDocument(pdf, [labeled[1]]);
    await review.open([labeled[1]]);
    const extraction = ui["extract-pdf-rules"];
    assert.equal(extraction.textContent, "Extraer reglas del PDF con Firebase");
    globalThis.confirm = prompt => {
      assert.match(prompt, /Se excluyen las respuestas de los campos/u);
      return false;
    };
    extraction.dispatchEvent(new Event("click"));
    assert.equal(extractionCalls, 0);
    globalThis.confirm = () => true;
    extraction.dispatchEvent(new Event("click"));
    await setImmediate();
    assert.equal(extractionCalls, 1);
    assert.equal(ui["pdf-rule-items"].children.length, 1);
    assert.deepEqual(flagged, new Set([labeled[1].field]));
    assert.match(ui["pdf-rule-items"].children[0].children[0].className, /field-error/u);
    assert.match(ui["pdf-rule-items"].children[0].children[0].children[1].textContent,
      /Introduce un correo electrónico válido.*página 2: «7\. E-Mail Address/u);

    // Reopening reuses the citation without another inference and applies it to the new saved value.
    review.close();
    const corrected = { ...labeled[1], saved: "ana@example.com" };
    assert.equal(review.updateDocument(pdf, [corrected]).size, 0);
    await review.open([corrected]);
    assert.equal(extraction.hidden, true);
    extraction.dispatchEvent(new Event("click"));
    assert.equal(extractionCalls, 1);
    assert.equal(ui["pdf-rule-items"].children[0].children[0].className, "review-entry");
    assert.match(ui["pdf-rule-items"].children[0].children[0].children[1].textContent, /Regla comprobada.*página 2/u);

    // Another PDF with the same widget ID must start with its own rules and no error marker.
    assert.equal(review.updateDocument({}, [labeled[1]]).size, 0);
    await review.open([labeled[1]]);
    assert.equal(extraction.hidden, false);
    assert.equal(ui["pdf-rule-items"].children.length, 0);
    review.close();
  } finally {
    if (previousConfirm) globalThis.confirm = previousConfirm;
    else delete globalThis.confirm;
    if (previousDocument) globalThis.document = previousDocument;
    else delete globalThis.document;
  }
}

/** Wait for three missing field names and clear batch marks when results arrive or the page changes. */
async function checkPageNamingControls() {
  const ui = controls(["page-naming", "name-page-fields", "order-page-fields", "page-naming-status"]);
  const { promise, resolve } = Promise.withResolvers();
  const first = { pageNumber: 1 };
  const second = { pageNumber: 2 };
  const targets = [
    { field: {}, id: "F1", left: 120, top: 50, width: 90, height: 20 },
    { field: {}, id: "F2", left: 210, top: 50, width: 90, height: 20 },
    { field: {}, id: "F3", left: 710, top: 750, width: 90, height: 20 },
  ];
  const applied = [];
  let marked = [];
  let requests = 0;
  const panel = createPageNamePanel(ui, createCopy("es"), (page, proposals) => {
    assert.deepEqual(marked, []);
    applied.push({ page, proposals });
    return proposals.length;
  }, async () => ({
    pageNamingAvailability: async () => "available",
    async namePageFields(batches, snapshot, events) {
      requests++;
      assert.deepEqual(batches.map(batch => batch.map(target => target.id)), [["F1", "F2"], ["F3"]]);
      assert.ok(batches.flat().every(target => !Object.hasOwn(target, "field")));
      events.onBatch(1, 2, batches[0]);
      assert.equal(await snapshot(batches[0]), "png");
      await promise;
      if (!events.isCurrent()) return;
      events.onNames([{ id: "F2", titles: { es: "Dirección", en: "Address" } }]);
      events.onBatch(2, 2, batches[1]);
      assert.deepEqual(marked, [targets[2].field]);
      throw new Error("The second batch failed");
    },
  }), group => { marked = group; }, undefined, async () => ({}));
  const createSnapshot = () => async () => "png";
  panel.select({ page: first, targets: targets.slice(0, 2), createSnapshot });
  assert.equal(ui["page-naming"].hidden, false);
  assert.equal(ui["name-page-fields"].disabled, true);
  assert.match(ui["page-naming-status"].textContent, /requiere al menos tres/u);
  ui["name-page-fields"].dispatchEvent(new Event("click"));
  assert.equal(requests, 0);

  // An active request cannot apply a result to a different PDF page.
  panel.select({ page: first, targets, createSnapshot, waitingForOcr: true });
  await setImmediate();
  assert.equal(ui["name-page-fields"].disabled, true);
  assert.match(ui["page-naming-status"].textContent, /Esperando a Tesseract/u);
  panel.select({ page: first, targets, createSnapshot });
  assert.equal(ui["name-page-fields"].disabled, false);
  ui["name-page-fields"].dispatchEvent(new Event("click"));
  assert.deepEqual(marked, targets.slice(0, 2).map(target => target.field));
  panel.select({ page: second, targets, createSnapshot });
  assert.deepEqual(marked, []);
  resolve();
  await setImmediate();
  assert.deepEqual(applied, []);
  ui["name-page-fields"].dispatchEvent(new Event("click"));
  await setImmediate();
  assert.equal(requests, 2);
  assert.equal(applied[0].page, second);
  assert.equal(applied[0].proposals[0].field, targets[1].field);
  assert.deepEqual(marked, []);
}

/** Reject incomplete or invented model IDs before they can change field navigation. */
function checkPageOrder() {
  const targets = [{ id: "F1" }, { id: "F2" }, { id: "F3" }];
  assert.deepEqual(parsePageOrder('{"order":["F2","F1","F3"]}', targets), ["F2", "F1", "F3"]);
  assert.equal(parsePageOrder('{"order":["F2","F2","F3"]}', targets), undefined);
  assert.equal(parsePageOrder('{"order":["F2","F1"]}', targets), undefined);
  assert.equal(parsePageOrder('{"order":["F2","F1","F4"]}', targets), undefined);
}

/** Announce both outcomes once and ignore a result belonging to a page the user left. */
async function checkPageOrderNotices() {
  const ui = controls(["page-naming", "name-page-fields", "order-page-fields", "page-naming-status"]);
  const button = ui["order-page-fields"];
  const order = ["F2", "F1"];
  const requests = [order, undefined, order];
  const applied = [];
  const notices = [];
  const panel = createPageNamePanel(ui, createCopy("es"), () => 0, async () => ({
    pageNamingAvailability: async () => "available",
    orderPageFields: async () => requests.shift(),
  }), undefined, (key, success) => notices.push([key, success]), async () => ({}));
  const context = {
    page: {}, targets: [], editableCount: 2, createSnapshot: () => undefined,
    createOrder: () => ({ targets: [], apply: value => Boolean(applied.push(value)) }),
  };
  panel.select(context);
  await setImmediate();
  for (const success of [true, false]) {
    button.dispatchEvent(new Event("click"));
    assert.equal(button.disabled, true);
    await setImmediate();
    assert.equal(button.disabled, false);
    assert.equal(notices.at(-1)[1], success);
  }
  button.dispatchEvent(new Event("click"));
  panel.select({ ...context, page: {} });
  await setImmediate();
  assert.deepEqual(applied, [order]);
  assert.deepEqual(notices.map(([, success]) => success), [true, false]);
  assert.equal(notices[0][0], "Nano organized the fields to guide you through the form.");
}

/** Cloud ordering is offered without local vision and sends nothing when declined. */
async function checkCloudOrderConsent() {
  const ui = controls(["page-naming", "name-page-fields", "order-page-fields", "page-naming-status"]);
  const config = {};
  const targets = [{ id: "F1" }, { id: "F2" }];
  const order = ["F2", "F1"];
  const requests = [];
  const panel = createPageNamePanel(ui, createCopy("en"), () => 0, async () => ({
    pageNamingAvailability: async () => "unavailable",
    hasCloudConfig: settings => settings === config,
    async orderPageFieldsWithFirebase(fields, snapshot, settings, events) {
      requests.push({ fields, settings });
      assert.equal(events.isCurrent(), true);
      return order;
    },
  }), undefined, undefined, async () => config);
  panel.select({ page: {}, targets: [], editableCount: 2, createSnapshot: () => undefined,
    createOrder: () => ({ targets, apply: value => value === order }) });
  await setImmediate();
  const button = ui["order-page-fields"];
  assert.equal(button.textContent, "Order fields with Firebase");
  assert.equal(button.disabled, false);

  // Simulate both consent outcomes before any SDK request is allowed.
  const originalConfirm = globalThis.confirm;
  try {
    globalThis.confirm = () => false;
    button.dispatchEvent(new Event("click"));
    assert.equal(requests.length, 0);
    globalThis.confirm = () => true;
    button.dispatchEvent(new Event("click"));
    await setImmediate();
    assert.deepEqual(requests, [{ fields: targets, settings: config }]);
    assert.equal(ui["page-naming-status"].textContent, "Firebase organized the fields to guide you through the form.");
  } finally {
    if (originalConfirm) globalThis.confirm = originalConfirm;
    else delete globalThis.confirm;
  }
}

/** Keep large batches bounded even where many fields occupy the same area. */
function checkPageNamingGroups() {
  const widgets = Array.from({ length: 18 }, (_, index) => ({
    id: "F" + index, left: 50 + 25 * index, top: 30, width: 20, height: 20,
  }));
  const groups = groupPageTargets(widgets.toReversed());
  assert.deepEqual(groups, [widgets.slice(0, 12), widgets.slice(12)]);
  const twoRows = [
    { id: "F1", left: 50, top: 50, width: 420, height: 20 },
    { id: "F2", left: 75, top: 320, width: 215, height: 20 },
  ];
  assert.deepEqual(groupPageTargets(twoRows, .77), [twoRows]);
  assert.deepEqual(groupPageTargets(twoRows, .45), twoRows.map(widget => [widget]));
}

/** Check uploaded-field guidance and a response arriving after the selection changes. */
async function checkUploadedGuidance() {
  const label = "Enter veteran's name (Last, First, Middle) exactly as it appears on service records.";
  const veteran = { fieldName: "Text004", alternativeText: label, fieldValue: "Example filled value" };
  const branch = { fieldName: "Service.Branch_of_Service", alternativeText: "" };
  const unknown = { fieldName: "form[0].subform[1].FillText35[0]", alternativeText: "Field 35" };
  const givenNames = readableFieldLabel({ fieldName: "3 NombresFirst names Given names" });
  const expected = ["Nombre del veterano", "Escribe primero el apellido, luego el nombre y el segundo nombre."];
  const form = {};
  const source = { formTitle: "Application for veterans' preference", section: "Veteran information" };
  const summary = "El formulario sirve para solicitar preferencia para veteranos.";
  const ui = controls(["uploaded-field-help", "explain-field", "uploaded-field-status"]);
  const { promise, resolve } = Promise.withResolvers();
  const completed = [];
  let requests = 0;
  const panel = createUploadedFieldPanel(ui, createCopy("es"), field => completed.push(field), async () => ({
    deviceAvailability: async () => "available",
    async explainFieldLabel(input, events, context) {
      requests++;
      assert.equal(input, label);
      assert.ok(!input.includes(veteran.fieldValue));
      assert.deepEqual(context, source);
      return promise;
    },
  }));

  // Keep the action unavailable for generated field IDs and make it explicit for readable labels.
  assert.equal(readableFieldLabel(unknown), undefined);
  assert.equal(readableFieldLabel(branch), "Branch of Service");
  assert.equal(pdfFieldTitle(givenNames, "es"), "Nombres");
  assert.equal(pdfFieldTitle("1. Apellido(s)/Surname(s):", "en"), "Surname(s)");
  assert.equal(pdfFieldTitle("City/State", "es"), "City/State");
  panel.select(unknown, readableFieldLabel(unknown));
  assert.equal(ui["explain-field"].disabled, true);
  assert.match(ui["uploaded-field-status"].textContent, /localizar este campo/u);
  panel.select(veteran, readableFieldLabel(veteran), { form, source });
  await setImmediate();
  assert.equal(requests, 0);
  ui["explain-field"].dispatchEvent(new Event("click"));
  assert.equal(ui["explain-field"].disabled, true);
  resolve([...expected, summary]);
  await setImmediate();
  assert.deepEqual(completed, [veteran]);
  assert.deepEqual(panel.guidanceFor(veteran), [...expected, summary]);
  assert.equal(panel.summaryFor(form), summary);
  assert.equal(panel.summaryFor({}), undefined);
  assert.equal(panel.guidanceFor(branch), undefined);
  assert.equal(ui["explain-field"].disabled, false);

  // Returning to a field reuses its explanation and offers an explicit regeneration.
  panel.select(branch, readableFieldLabel(branch));
  panel.select(veteran, readableFieldLabel(veteran));
  assert.equal(ui["explain-field"].disabled, false);
  assert.equal(ui["explain-field"].textContent, "Regenerar explicación");
  panel.select(branch, "City");
  assert.equal(ui["explain-field"].disabled, false);
  assert.equal(requests, 1);
}

/** Check explicit cloud use when Nano is absent and keep uploaded PDF context on the device. */
async function checkCloudFieldExplanation() {
  const ui = controls(["uploaded-field-help", "explain-field", "uploaded-field-status"]);
  const requests = [];
  const config = { test: true };
  const answer = ["Ciudad", "Escribe la ciudad de la dirección postal."];
  const panel = createUploadedFieldPanel(ui, createCopy("es"), () => {}, async () => ({
    deviceAvailability: async () => "unavailable",
    hasCloudConfig: candidate => candidate === config,
    explainFieldLabel() { assert.fail("Nano is unavailable."); },
    async explainFieldLabelWithFirebase(label, settings, events, source) {
      requests.push({ label, settings, source });
      return answer;
    },
  }), undefined, async () => config);
  const field = { fieldName: "city", fieldValue: "Example private value" };
  panel.select(field, "City", { cloudLabel: "City", source: { nearbyText: ["Private PDF text"] }, automatic: true });
  await setImmediate();
  assert.equal(ui["explain-field"].disabled, false);
  assert.equal(ui["explain-field"].textContent, "Explicar con Firebase");
  assert.deepEqual(requests, []);
  ui["explain-field"].dispatchEvent(new Event("click"));
  await setImmediate();
  assert.deepEqual(requests, [{ label: "City", settings: config, source: undefined }]);
  assert.deepEqual(panel.guidanceFor(field), answer);
  panel.select({ fieldName: "unreadable" });
  assert.equal(ui["explain-field"].disabled, true);
}

/** Identify a widget only after a click and ignore results after navigation. */
async function checkFocusedGuidance() {
  const ui = controls(["uploaded-field-help", "explain-field", "uploaded-field-status"]);
  const first = { fieldName: "Field1" };
  const second = { fieldName: "Field2" };
  const requests = [];
  const panel = createUploadedFieldPanel(ui, createCopy("es"), () => {}, async () => ({
    pageNamingAvailability: async () => "available",
    async explainFieldCrop(target, snapshot, events) {
      const deferred = Promise.withResolvers();
      requests.push({ target, events, ...deferred });
      return deferred.promise;
    },
  }));
  const focus = field => panel.select(field, undefined, { capture: () => ({ target: { reference: field.fieldName }, snapshot() {} }) });
  focus(first);
  await setImmediate();
  assert.equal(requests.length, 0);
  ui["explain-field"].dispatchEvent(new Event("click"));
  assert.equal(requests[0].target.reference, "Field1");
  focus(second);
  assert.equal(requests[0].events.isCurrent(), false);
  requests[0].resolve({ guidance: ["Primero", "Texto del primer campo."] });
  await setImmediate();
  assert.equal(panel.guidanceFor(first), undefined);
  assert.equal(requests.length, 1);
  ui["explain-field"].dispatchEvent(new Event("click"));
  assert.equal(requests[1].target.reference, "Field2");
  requests[1].resolve({ guidance: ["Segundo", "Texto del segundo campo."] });
  await setImmediate();
  assert.equal(panel.guidanceFor(second)[0], "Segundo");
}

/** Keep OCR on the current page, preserve native text and retry failed scans. */
async function checkOcrControls() {
  const ui = controls(["paper", "ocr-status", "ocr-retry"]);
  let highlighted;
  ui.paper.setAttribute = (key, value) => {
    assert.equal(key, "data-ocr-active");
    highlighted = value;
  };
  const page = {};
  const source = { text: "City", left: 10, top: 10, width: 30, height: 10 };
  const different = { ...source, text: "Apartment", top: 50 };
  const read = [];
  let attempts = 0;
  const panel = createOcrPanel(ui, createCopy("es"), (owner, spans) => {
    read.push([owner, spans]);
    return mergePageText([source], spans).length > 1;
  }, async () => {
    assert.equal(highlighted, "true");
    if (++attempts === 1) throw new Error("OCR initialization failed");
    return [{ ...source, text: "Clty" }, different];
  });
  panel.select(page);
  await setImmediate();
  assert.equal(panel.status(), "failed");
  assert.equal(ui["ocr-retry"].hidden, false);
  ui["ocr-retry"].dispatchEvent(new Event("click"));
  await setImmediate();
  assert.equal(panel.status(), "completed");
  assert.equal(highlighted, "false");
  assert.equal(read[0][0], page);
  assert.deepEqual(mergePageText([source], read[0][1]), [source, different]);
  panel.select();
  panel.select(page);
  assert.equal(attempts, 2);
}

/** Prefer metadata and ignore a value printed inside a form field. */
function checkPrintedLabels() {
  const field = { id: "target", fieldType: "Tx", fieldName: "Text19" };
  const boxes = new Map([[field.id, { left: 40, top: 115, width: 200, height: 22 }]]);
  const caption = { text: "4. Fecha de nacimiento/Date of birth:", left: 40, top: 100, width: 165, height: 9 };
  const value = { text: "Example value:", left: 45, top: 118, width: 55, height: 10 };
  const spans = [caption, value];
  assert.equal(findPrintedLabels([field], boxes, spans).get(field)?.text, caption.text);
  const nearby = { ...field, id: "neighbor", fieldName: "Text20" };
  boxes.set(nearby.id, boxes.get(field.id));
  assert.equal(findPrintedLabels([field, nearby], boxes, spans).size, 0);

  // Recover the lead from the same column even when the metadata only repeats the final word.
  const issuer = { ...field, alternativeText: "(country):" };
  const tail = { ...caption, text: "(country):", top: 102, width: 40 };
  const prefix = { ...caption, text: "16. Expedido por (país)/Issued by", top: 91 };
  const number = { ...prefix, text: "16.", width: 14 };
  const words = { ...prefix, text: "Expedido por (país)/Issued by", left: 56, width: 149 };
  const otherColumn = { ...prefix, text: "15. Válido hasta/Valid", left: -140 };
  const expected = "16. Expedido por (país)/Issued by (country):";
  assert.equal(findPrintedLabels([issuer], boxes, [otherColumn, prefix, tail, value]).get(issuer)?.text, expected);
  assert.equal(findPrintedLabels([issuer], boxes, [number, words, tail]).get(issuer)?.text, expected);
  assert.equal(pdfFieldTitle(expected, "es"), "Expedido por (país)");
  assert.equal(findPrintedLabels([issuer], boxes, [otherColumn, tail]).size, 0);

  // Match a split inline caption and use an example only in its subsistence section.
  const left = { text: "Otros (especifíquese)/", left: 300, top: 178, width: 94, height: 9 };
  const right = { text: "Other (please specify):", left: 396, top: 178, width: 100, height: 9 };
  const heading = { text: "Medios de subsistencia/Means of subsistence:", left: 289, top: 110, width: 181, height: 9 };
  const fromAnotherColumn = { ...heading, left: 38 };
  const boxesInline = new Map([[field.id, { left: 500, top: 165, width: 90, height: 40 }]]);
  const extracted = findPrintedLabels([field], boxesInline, [heading, left, right]).get(field);
  assert.equal(pdfFieldTitle(extracted.text, "es"), "Otros (especifíquese)");
  assert.equal(extracted.example, "Comidas durante la estancia.");
  assert.equal(findPrintedLabels([field], boxesInline, [fromAnotherColumn, left, right]).get(field)?.example, undefined);

  // A leading checkbox can share the span with a label for two overlapping copies of one field.
  const duplicate = { ...field, id: "duplicate" };
  const checkbox = { id: "choice", fieldType: "Btn", checkBox: true };
  const captionWithBox = {
    text: "□ Otros (especifíquese)/Other (please specify)",
    left: 55.56, top: 332.6, width: 147.93, height: 8.9,
  };
  const means = { ...heading, left: 55.6, top: 268.2 };
  const visibleBox = { left: 49.71, top: 342.82, width: 197.24, height: 35.3 };
  const overlapping = new Map([
    [field.id, visibleBox], [duplicate.id, { ...visibleBox, top: 342.32 }],
    [checkbox.id, { left: 56.15, top: 335.89, width: 3.85, height: 3.85 }],
  ]);
  const duplicates = findPrintedLabels([field, duplicate, checkbox], overlapping, [means, captionWithBox]);
  assert.equal(pdfFieldTitle(duplicates.get(field).text, "es"), "Otros (especifíquese)");
  assert.deepEqual(duplicates.get(field), duplicates.get(duplicate));
  assert.equal(duplicates.get(duplicate).example, "Comidas durante la estancia.");

  // Read a multi-line signature caption that spills slightly over the neighboring field's edge.
  const signature = { id: "signature", fieldType: "Sig", fieldName: "Firma33" };
  const rowLabel = [
    { left: 297.77, top: 603.36, width: 235.57, height: 9.96, text: "Firma (firma de la persona que ejerce la patria potestad o del" },
    { left: 297.77, top: 613.68, width: 226.84, height: 9.96, text: "tutor legal, su procede)/ Signature (for minors, signature of" },
    { left: 297.77, top: 624.12, width: 134.45, height: 9.96, text: "parental authority/legal guardian):" },
  ];
  const signatureBoxes = new Map([
    [field.id, { left: 48.25, top: 613.59, width: 249.6, height: 72.45 }],
    [signature.id, { left: 299.73, top: 635.71, width: 246.48, height: 48.50 }],
  ]);
  assert.equal(findPrintedLabels([field, signature], signatureBoxes, rowLabel).get(signature)?.text,
    rowLabel.map(line => line.text).join(" "));
}

/** Keep complete bilingual captions between tightly stacked text fields. */
function checkStackedNationalityLabels() {
  const fields = ["Texto4", "Texto5", "Texto6"].map(fieldName => ({ id: fieldName, fieldName, fieldType: "Tx" }));
  const boxes = new Map(fields.map((field, index) => [field.id, {
    left: 317.2, width: 133, top: [351.57, 388.81, 416.34][index], height: [19.11, 18.78, 16.84][index],
  }]));
  const spans = [
    [332.73, 98.44, "7. Nacionalidad actual/Current"],
    [341.85, 36.44, "nationality:"],
    [369.47, 131.56, "Nacionalidad de nacimiento, si difiere de"],
    [378.71, 132.71, "la actual/ Nationality at birth, if different:"],
    [406.31, 130.67, "Otras nacionalidades/Other nationalities:"],
  ].map(([top, width, text]) => ({ left: 316.27, height: 8.9, top, width, text }));
  const labels = findPrintedLabels(fields, boxes, spans);
  assert.deepEqual(fields.map(field => pdfFieldTitle(labels.get(field).text, "es")), [
    "Nacionalidad actual", "Nacionalidad de nacimiento, si difiere de la actual", "Otras nacionalidades",
  ]);
  assert.deepEqual(fields.map(field => pdfFieldTitle(labels.get(field).text, "en")), [
    "Current nationality", "Nationality at birth, if different", "Other nationalities",
  ]);
}

/** Resolve an inline qualifier and a long, wrapped bilingual label on the same page. */
function checkQualifiedSchengenLabels() {
  const marital = { id: "marital", fieldName: "Texto7", fieldType: "Tx" };
  const other = { id: "other", fieldName: "OtrosOther", fieldType: "Btn", checkBox: true };
  const guardian = { id: "guardian", fieldName: "Texto8", fieldType: "Tx" };
  const boxes = new Map([
    [marital.id, { left: 334.4, top: 480.8, width: 116.3, height: 18.46 }],
    [other.id, { left: 391.45, top: 474.59, width: 3.85, height: 3.85 }],
    [guardian.id, { left: 49.07, top: 536.82, width: 400.31, height: 45.02 }],
  ]);
  const qualifier = [
    { left: 229.97, top: 434.39, width: 94.42, height: 8.9, text: "9. Estado civil/Marital status:" },
    { left: 238.37, top: 480.35, width: 95.70, height: 8.9, text: "(especifíquese/please specify)" },
  ];
  const rows = [
    [499.31, 48.24, 401.39, "10. Persona que ejerce la patria potestad (en caso de menores de edad)/tutor legal ("],
    [508.55, 48.24, 275.79, "nombre, dirección y nacionalidad)/"],
    [508.55, 327.19, 96.82, "In the case of minors: parental"],
    [517.67, 48.24, 390.11, "authority/legal guardian (surname, first name, address and"],
    [526.94, 48.24, 39.05, "nationality):"],
  ].map(([top, left, width, text]) => ({ top, left, width, height: 8.9, text }));

  // Require the section and checkbox for the qualifier, and preserve the complete guardian prompt.
  const labels = findPrintedLabels([marital, other, guardian], boxes, [...qualifier, ...rows]);
  assert.equal(pdfFieldTitle(labels.get(marital).text, "es"), "Otro estado civil");
  assert.match(labels.get(marital).help, /marcaste «Otros»/);
  assert.equal(findPrintedLabels([marital], boxes, qualifier).has(marital), false);
  assert.equal(labels.get(guardian).text, rows.map(span => span.text).join(" "));
  assert.equal(pdfFieldTitle(labels.get(guardian).text, "es"), "Patria potestad o tutela legal");
  assert.equal(findPrintedLabels([guardian], boxes, [rows.at(-1)]).has(guardian), false);
}

/** Read a three-line caption whose last line touches the top of its text field. */
function checkSchengenFamilyLabel() {
  const field = { id: "family", fieldName: "Texto14", fieldType: "Tx" };
  const boxes = new Map([[field.id, { left: 47.77, top: 720.79, width: 402.58, height: 19.43 }]]);
  const spans = [
    [694.48, 385.35, "17. Datos personales del miembro de la familia"],
    [703.72, 382.37, "cuando proceda / Personal data of the family"],
    [712.96, 400.75, "member, if applicable:"],
  ].map(([top, width, text]) => ({ left: 48.24, top, width, height: 8.9, text }));
  const found = findPrintedLabels([field], boxes, spans).get(field).text;
  assert.equal(found, spans.map(span => span.text).join(" "));
  assert.equal(pdfFieldTitle(found, "es"), "Datos del familiar (si procede)");
}

/**
 * Verify identity, address, and amount labels against the actual Form 1040.
 * @param {object} pdf - The loaded 2025 IRS sample.
 */
async function checkIRS1040Labels(pdf) {
  for (const number of [1, 2]) {
    // Use the PDF.js coordinates used by the viewer, including the split page-one title.
    const page = await pdf.getPage(number);
    const fields = await readFields(page);
    const viewport = page.getViewport({ scale: 1 });
    const boxes = new Map(fields.map(field => [field.id, fieldBox(viewport, field.rect)]));
    const spans = textBoxes(viewport, await page.getTextContent());
    const labels = findIRS1040Labels(fields, boxes, spans);
    assert.equal(labels.size, number === 1 ? 39 : 32);
    if (number === 1) {
      // Check the two visually identical last-name labels and their surrounding rows.
      assert.equal(labels.get(fields[17]).titles.en, "Your first name and middle initial");
      assert.deepEqual(labels.get(fields[18]).titles, { en: "Your last name", es: "Apellido del contribuyente" });
      assert.equal(labels.get(fields[19]).titles.en, "Your Social Security number");
      assert.equal(labels.get(fields[20]).titles.en, "Spouse’s first name and middle initial");
      assert.deepEqual(labels.get(fields[21]).titles, { en: "Spouse’s last name", es: "Apellido del cónyuge" });
      assert.equal(labels.get(fields[22]).titles.en, "Spouse’s Social Security number");
      assert.equal(labels.get(fields[26]).titles.es, "Estado");
      const evidence = findPrintedEvidence(fields, boxes, spans);
      assert.deepEqual(evidence.get(fields[18]), ["Last name"]);
      assert.deepEqual(evidence.get(fields[21]), ["Last name"]);
      assert.equal(labels.get(fields[87]).titles.es, "1a · Total de la casilla 1 de los formularios W-2");
      assert.equal(labels.get(fields[99]).titles.es, "2b · Intereses tributables");
      assert.equal(labels.has(fields[94]), false, "the text description for 1h is separate from its amount box");
    } else {
      assert.equal(labels.get(fields[0]).titles.en, "11b · Adjusted gross income from line 11a");
    }
  }
}

/**
 * Follow the requester's real input handlers before applying to the sample PDF.
 * @returns {Promise<string>} The auto-populated value to apply without a staging click.
 */
async function checkRequesterDraft() {
  const ui = controls([
    "requester-panel", "requester-name", "requester-address", "requester-explanation",
    "requester-correct", "requester-explain", "address-suggestion", "address-candidate",
    "address-note", "address-accept", "requester-model-status", "field-status", "requester-example", "answer",
  ]);
  const name = "Asociación Ejemplo";
  const address = "24 Oak Street\nSan Ejemplo, Nuevo México";
  const proposed = address.replace("Nuevo México", "New Mexico");
  const requester = createRequesterPanel(ui, async () => ({
    deviceAvailability: async () => "available",
    async getAddressSuggestion(input) {
      assert.equal(input, address);
      return { suggestedAddress: proposed, noteEs: "Confirma la localidad.", source: "On device", inferenceMs: 12 };
    },
  }));

  // Populate the preview through typing and require no separate review button.
  requester.select({});
  ui["requester-name"].value = name;
  ui["requester-name"].dispatchEvent(new Event("input"));
  assert.ok(!requester.canApply(), "partial draft cannot apply an empty field");
  ui["requester-address"].value = address;
  ui["requester-address"].dispatchEvent(new Event("input"));
  assert.ok(requester.canApply());
  const typedValue = ui.answer.value;
  assert.equal(typedValue, formatRequester(name, address));

  // A suggestion remains separate until chosen and disappears on address edits.
  await setImmediate();
  ui["requester-correct"].dispatchEvent(new Event("click"));
  await setImmediate();
  assert.equal(ui["address-suggestion"].hidden, false);
  assert.equal(ui.answer.value, typedValue);
  ui["address-accept"].dispatchEvent(new Event("click"));
  assert.equal(ui.answer.value, formatRequester(name, proposed));
  assert.equal(ui["address-suggestion"].hidden, true);
  return typedValue;
}

/**
 * Stage and review text in a multiline widget selected using PDF metadata.
 * @param {object} field - The selected field from the sample PDF.
 * @param {object|undefined} nextField - A second eligible widget on another page.
 * @returns {Promise<string>} The edited English draft to export.
 */
async function checkDeclarationDraft(field, nextField) {
  const ui = controls([
    "declaration-panel", "declaration-source", "declaration-translate", "declaration-status",
    "declaration-review", "declaration-issues", "declaration-fix", "field-status", "answer",
    "declaration-cloud", "declaration-consent", "declaration-send", "declaration-cancel",
    "spanish-review", "back-translate", "back-cloud", "back-consent", "back-send", "back-cancel",
    "back-status", "back-result", "back-text",
  ]);
  const translationEn = "On May 14, 2025, Ana López handed me 2 envelopes at the front desk. I signed the receipt at 10:30.\n\n" +
    "On May 16, 2025, I sent a copy to Miguel Pérez. I did not see who received it.";
  const translationWithAM = translationEn.replace("10:30.", "10:30 AM.");
  const modelDraft = translationWithAM.replace("2 envelopes", "two envelopes");
  const cloud = Boolean(nextField);
  const config = { firebase: { projectId: "test-project" } };
  let calls = 0;
  let reviewCalls = 0;
  let pending;
  let reviewedEnglish;
  const copy = createCopy();
  /**
   * Simulate one successful response after recording the approved input.
   * @param {string} input - Text sent to the selected model.
   * @returns {Promise<object>} The fictitious draft and source.
   */
  async function response(input) {
    calls++;
    assert.equal(input, sampleTextEs);
    if (pending) await pending;
    return { translationEn: modelDraft, source: cloud ? "Cloud" : "On device", inferenceMs: 12 };
  }
  /**
   * Capture the exact English editor content submitted for Spanish review.
   * @param {string} input - The current English draft.
   * @returns {object} The fictitious Spanish reading and source.
   */
  function reviewResponse(input) {
    reviewCalls++;
    reviewedEnglish = input;
    return { translationEs: sampleTextEs, source: cloud ? "Cloud" : "On device", inferenceMs: 12 };
  }
  const panel = createDeclarationPanel(ui, async () => ({
    deviceAvailability: async () => cloud ? "unavailable" : "available",
    hasCloudConfig: value => value === config,
    translateDeclaration: response,
    async translateWithFirebase(input, settings) {
      assert.equal(settings, config);
      return response(input);
    },
    reviewDraftOnDevice: reviewResponse,
    reviewDraftWithFirebase(input, settings) {
      assert.equal(settings, config);
      return reviewResponse(input);
    },
  }), async () => config, copy);

  // Keep Nano's draft visible while prompting for exact numeric details.
  panel.select(field);
  assert.equal(ui["declaration-source"].value, "");
  ui["declaration-source"].value = sampleTextEs;
  ui["declaration-source"].dispatchEvent(new Event("input"));
  await setImmediate();
  assert.equal(ui["declaration-translate"].disabled, cloud);
  assert.equal(ui["declaration-cloud"].hidden, !cloud);
  if (cloud) {
    // Opening, canceling, or editing a draft must never authorize an upload.
    ui["declaration-send"].dispatchEvent(new Event("click"));
    ui["declaration-cloud"].dispatchEvent(new Event("click"));
    assert.equal(ui["declaration-consent"].hidden, false);
    ui["declaration-cancel"].dispatchEvent(new Event("click"));
    ui["declaration-send"].dispatchEvent(new Event("click"));
    assert.equal(calls, 0);
    ui["declaration-cloud"].dispatchEvent(new Event("click"));
    ui["declaration-source"].dispatchEvent(new Event("input"));
    ui["declaration-send"].dispatchEvent(new Event("click"));
    assert.equal(calls, 0);
    ui["declaration-cloud"].dispatchEvent(new Event("click"));
    ui["declaration-send"].dispatchEvent(new Event("click"));
  } else {
    ui["declaration-translate"].dispatchEvent(new Event("click"));
  }
  await setImmediate();
  assert.equal(calls, 1);
  assert.match(ui["declaration-status"].textContent, cloud ? /^Cloud/ : /^On device/);
  assert.equal(ui.answer.value, modelDraft);
  assert.equal(ui["declaration-review"].hidden, false);
  assert.match(ui["declaration-issues"].textContent, /Missing from the draft · 2/);
  assert.equal(panel.canApply(field, modelDraft), false);
  assert.equal(ui["declaration-fix"].textContent, "Replace “two” with “2”");
  ui["declaration-fix"].dispatchEvent(new Event("click"));
  assert.equal(ui.answer.value, translationWithAM);
  assert.match(ui["declaration-issues"].textContent, /10:30 → 10:30 AM/);
  assert.equal(panel.canApply(field, translationWithAM), false);
  assert.equal(ui["declaration-fix"].textContent, "Replace “10:30 AM” with “10:30”");
  ui["declaration-fix"].dispatchEvent(new Event("click"));
  assert.equal(ui.answer.value, translationEn);
  assert.equal(ui["declaration-review"].hidden, true);

  // A source edit still requires a current English draft after applying a numeric fix.
  ui["declaration-source"].value += "\nTexto actualizado.";
  ui["declaration-source"].dispatchEvent(new Event("input"));
  assert.equal(panel.canApply(field, translationEn), false);

  // Verify the editable text and reject content taller than the printed box.
  ui.answer.value = translationEn.replace("front desk", "reception desk");
  ui.answer.dispatchEvent(new Event("input"));
  const measure = text => text.length * 6;
  assert.ok(multilineTextFits(field, ui.answer.value, measure));
  assert.ok(!multilineTextFits(field, "Extra line.\n".repeat(40), measure));
  assert.ok(!multilineTextFits(field, "A long wrapped line. ".repeat(200), measure));
  const checkedDraft = ui.answer.value;

  // Switching the UI language keeps the draft and enables a separate check of its exact content.
  copy.setLanguage("es");
  panel.refreshLocale();
  assert.equal(ui.answer.value, checkedDraft);
  assert.equal(ui["spanish-review"].hidden, false);
  assert.equal(ui["back-translate"].disabled, cloud);
  if (cloud) {
    // The English draft can only leave the browser after a fresh, specific confirmation.
    ui["back-send"].dispatchEvent(new Event("click"));
    ui["back-cloud"].dispatchEvent(new Event("click"));
    assert.equal(ui["back-consent"].hidden, false);
    ui["back-cancel"].dispatchEvent(new Event("click"));
    ui["back-send"].dispatchEvent(new Event("click"));
    assert.equal(reviewCalls, 0);
    ui["back-cloud"].dispatchEvent(new Event("click"));
    ui.answer.dispatchEvent(new Event("input"));
    ui["back-send"].dispatchEvent(new Event("click"));
    assert.equal(reviewCalls, 0);
    ui["back-cloud"].dispatchEvent(new Event("click"));
    ui["back-send"].dispatchEvent(new Event("click"));
  } else {
    ui["back-translate"].dispatchEvent(new Event("click"));
  }
  await setImmediate();
  assert.equal(reviewCalls, 1);
  assert.equal(reviewedEnglish, checkedDraft);
  assert.equal(ui["back-text"].textContent, sampleTextEs);
  assert.match(ui["back-status"].textContent, cloud ? /^En Firebase/ : /^En este dispositivo/);
  assert.equal(panel.getSpanishReading(field, checkedDraft), sampleTextEs);
  ui.answer.value = checkedDraft + "\nMy changes.";
  ui.answer.dispatchEvent(new Event("input"));
  assert.equal(ui["back-result"].hidden, true);
  assert.equal(panel.getSpanishReading(field, ui.answer.value), undefined);

  // A response started on one page must never populate another eligible field.
  if (nextField) {
    const { promise, resolve } = Promise.withResolvers();
    pending = promise;
    ui["declaration-source"].value = sampleTextEs;
    ui["declaration-source"].dispatchEvent(new Event("input"));
    ui["declaration-cloud"].dispatchEvent(new Event("click"));
    ui["declaration-send"].dispatchEvent(new Event("click"));
    panel.select(nextField);
    assert.equal(ui["declaration-source"].value, "");
    ui.answer.value = "Value on the next page";
    resolve();
    await setImmediate();
    assert.equal(ui.answer.value, "Value on the next page");
    assert.equal(ui["declaration-review"].hidden, true);
  }
  return checkedDraft;
}

/**
 * Check one real form through reading, editing, saving, and reopening.
 * @param {string} name - Source file name.
 * @param {number} count - Number of widgets expected in this sample.
 * @param {string|undefined} translationFont - Expected measurement family for assisted fixtures.
 */
async function check(name, count, translationFont) {
  const original = await readFile(new URL(name, samples));
  const task = loadPdf(original);
  let savedTask;
  try {
    // Check source coordinates and select text and checkbox examples by metadata.
    const pdf = await task.promise;
    const initial = await inspect(pdf);
    assert.equal(initial.length, count, "widget count");
    const widgets = initial.map(({ field }) => field);
    const requester = name === sample.pdfFile;
    const translation = Boolean(translationFont);
    if (requester) await checkW9SGuide(await pdf.getPage(1));
    if (name === irsSample) await checkIRS1040Labels(pdf);
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const pageWidgets = initial.filter(item => item.number === 1).map(item => item.field);
    const textField = requester ? widgets.find(field => field.fieldName === sample.widgetName)
      : translation ? pageWidgets.filter(supportsTranslation).sort((a, b) =>
        (b.rect[2] - b.rect[0]) * (b.rect[3] - b.rect[1]) - (a.rect[2] - a.rect[0]) * (a.rect[3] - a.rect[1]))[0]
      : widgets.find(field => editorType(field) === "text" && field.multiLine) ||
      widgets.find(field => editorType(field) === "text" && (!field.maxLen || field.maxLen >= 12));
    assert.ok(textField, "editable text widget");
    const checkbox = widgets.find(field => editorType(field) === "checkbox");
    const nextField = initial.find(item => item.number === 2 && supportsTranslation(item.field))?.field;
    if (name === mcSample) {
      // Verify the guide against the sample's actual text fields and checkbox export values.
      assert.equal(isMC030([pageWidgets]), true);
      const editable = pageWidgets.filter(field => editorType(field) !== "unsupported");
      assert.equal(editable.length, 26);
      assert.ok(editable.every(field => mc030Guidance(field, "es")?.help && mc030Guidance(field, "en")?.title));
      assert.deepEqual([10, 15, 18].map(index => mc030Guidance(pageWidgets[index], "es").title), [
        "Dirección postal del tribunal", "Número de caso", "Nombre del declarante",
      ]);
    }
    if (name === vaSample) {
      // Verify the guided Spanish coverage and the original English navigation labels.
      const continuation = initial.filter(item => item.number === 2).map(item => item.field);
      assert.equal(isVaForm([pageWidgets, continuation]), true);
      for (const { field, number } of initial) {
        const guide = spanishGuidance(field, number, true, false);
        assert.ok(guide?.every(Boolean), "Missing Spanish guidance for " + field.fieldName);
      }
      assert.equal(spanishGuidance(nextField, 2, true, false)[0], "Observaciones (continuación)");
      assert.deepEqual(pageWidgets.slice(0, 4).map(field => shortFieldLabel(field.alternativeText)), [
        "First name", "Middle initial", "Last name", "Veteran's Social Security Number",
      ]);
      const visual = sortFieldsVisually(pageWidgets.toReversed(), viewport);
      assert.deepEqual(visual.slice(0, 4), pageWidgets.slice(0, 4));
      assert.equal(visual.at(-1), textField);
      const signedDate = initial.filter(({ field, number }) =>
        number === 2 && field.alternativeText?.startsWith("10. DATE SIGNED."));
      assert.deepEqual(signedDate.map(({ field }) => shortFieldLabel(field.alternativeText)), [
        "Date signed · Month", "Date signed · Day", "Date signed · Year",
      ]);
      assert.equal(shortFieldLabel(nextField.alternativeText), "Remarks (Continued)");

      // Reproduce the last phone segment at the viewport sizes used by the viewer.
      const content = await page.getTextContent();
      const phone = pageWidgets.find(field => /\.LastFourNumbers\[/u.test(field.fieldName));
      assert.ok(phone, "last four phone digits");
      for (const scale of [1, 1.2, 1.38]) {
        const view = page.getViewport({ scale });
        const reflect = box => ({ ...box, left: view.width - box.left - box.width });
        const target = reflect(fieldBox(view, phone.rect));
        const blockers = [...pageWidgets.filter(field => field !== phone).map(field => fieldBox(view, field.rect)),
          ...textBoxes(view, content)].map(reflect);
        const bounds = { top: target.top - 130, bottom: target.top + target.height + 105 };
        const route = guideRoute(target, blockers, view.width, view.height, bounds);
        assert.ok(route?.length >= 3, "phone field has a visible detour");
        for (const [index, point] of route.slice(1).entries()) {
          const from = route[index];
          assert.ok(point.x === from.x || point.y === from.y, "orthogonal segment");
          assert.ok(point.y >= bounds.top && point.y <= bounds.bottom, "inside the visible page");
          assert.ok(blockers.every(box => Math.max(point.x, from.x) <= box.left ||
            Math.min(point.x, from.x) >= box.left + box.width || Math.max(point.y, from.y) <= box.top ||
            Math.min(point.y, from.y) >= box.top + box.height), "the route leaves PDF labels unobstructed");
        }
      }
    }
    if (translation) {
      assert.ok(supportsTranslation(textField), "the text area is eligible without a field mapping");
      assert.ok(fieldMeasurementFont(textField).includes(translationFont));
      if (pdf.numPages > 1) assert.ok(nextField, "the continuation field is independently eligible");
    }
    const answer = requester ? await checkRequesterDraft()
      : translation ? await checkDeclarationDraft(textField, nextField)
      : textField.multiLine ? "Sample response.\nSecond line." : "Sample entry";
    applyValue(pdf, textField, answer, widgets);
    if (checkbox) applyValue(pdf, checkbox, true, widgets);

    // Reopen the exported bytes and compare all widget IDs, pages, and positions.
    const bytes = await pdf.saveDocument();
    savedTask = loadPdf(bytes);
    const saved = await savedTask.promise;
    const result = await inspect(saved);
    assert.equal(saved.numPages, pdf.numPages);
    const geometry = list => list.map(({ field, number, box }) => [field.id, number, box]);
    assert.deepEqual(geometry(result), geometry(initial), "widget geometry");
    const savedField = id => result.find(({ field }) => field.id === id).field;
    assert.equal(fieldValue(saved, savedField(textField.id)), answer, "saved text");
    if (checkbox) assert.equal(fieldValue(saved, savedField(checkbox.id)), true, "saved checkbox");
    assert.deepEqual(await readFile(new URL(name, samples)), original, "unaltered source");
    if (output) await writeFile(join(output, name), bytes);
    console.log(name + ": " + count + " widgets; text" + (checkbox ? " and checkbox" : "") + " persisted");
  } finally {
    await savedTask?.destroy();
    await task.destroy();
  }
}

if (output) await mkdir(output, { recursive: true });
await checkReviewStartupAsset();
await checkPdfRuleSources();
await checkVaValidationCoverage();
checkFormRules();
checkNanoConversation();
checkPageOrder();
await checkPageOrderNotices();
await checkCloudOrderConsent();
checkFormReviewEvidence();
await checkFormValidationControls();
checkPrintedLabels();
checkStackedNationalityLabels();
checkQualifiedSchengenLabels();
checkSchengenFamilyLabel();
await checkUploadedGuidance();
await checkCloudFieldExplanation();
await checkFocusedGuidance();
await checkPageNamingControls();
await checkOcrControls();
checkPageNamingGroups();
for (const [name, count, translationFont] of cases) await check(name, count, translationFont);
