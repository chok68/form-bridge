import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundleBrowser } from "./bundle.mjs";
import { parseAddressSuggestion } from "./address-assistance.mjs";
import {
  parseDeclarationTranslation, reviewDeclarationNumbers, reviewDeclarationTimes, sampleTextEs,
} from "./declaration-assistance.mjs";
import { buildFieldGuidancePrompt, formatRequester, parseAssistance, parseFieldGuidance, sample } from "./field-assistance.mjs";

const expected = {
  explanationEs: "Escribe el nombre y la dirección de quien solicita el formulario.",
  proposedAnswerEn: "Applicant: Ejemplo Library",
};
const originalAddress = "24 Oak St., Suite 2B\nSan Ejemplo, Nuevo México 01103";
const addressProposal = {
  suggestedAddress: "24 Oak St., Suite 2B\nSan Ejemplo, New Mexico 01103",
  noteEs: "Confirma el nombre de la ciudad.",
};
const translationEn = "On May 14, 2025, Ana López handed me 2 envelopes at the front desk. I signed the receipt at 10:30.\n\n" +
  "On May 16, 2025, I sent a copy to Miguel Pérez. I did not see who received it.";
const translationWithWord = translationEn.replace("2 envelopes", "two envelopes");
const uploadedLabel = "Enter veteran's name (Last, First, Middle) as it appears on service records.";
const uploadedGuidance = {
  understood: true, titleEs: "Nombre del veterano",
  explanationEs: "Escribe el apellido, el nombre y el segundo nombre tal como aparecen en sus registros de servicio.",
};

// Bundle the browser entry so the check executes Firebase's actual Chrome adapter.
const bundle = await bundleBrowser("firebase-assistance.mjs");
const directory = await mkdtemp(join(tmpdir(), "form-bridge-nano-check-"));
const entry = join(directory, "firebase-browser.mjs");
await writeFile(entry, bundle);
const library = await import(entry);
await rm(directory, { recursive: true });

test("Firebase requests a structured local answer without making an HTTP request", async t => {
  let promptCalls = 0;
  let fail = false;
  const activity = [];
  const conversation = [];
  // Supply a test double only for the browser Prompt API. Keep the Firebase SDK real.
  const create = t.mock.fn(async () => ({
    async prompt(messages, options) {
      ++promptCalls;
      if (fail) throw new Error("Simulated model error");
      const prompt = messages[0].content[0].value;
      if (options.responseConstraint.required[0] === "translationEn") {
        assert.ok(prompt.includes(JSON.stringify({ text: sampleTextEs })));
        assert.deepEqual(options.responseConstraint.required, ["translationEn"]);
        return JSON.stringify({ translationEn: translationWithWord });
      }
      if (options.responseConstraint.required[0] === "translationEs") {
        assert.ok(prompt.endsWith(JSON.stringify({ text: translationEn })));
        return JSON.stringify({ translationEs: sampleTextEs });
      }
      if (options.responseConstraint.required[0] === "understood") {
        assert.ok(prompt.endsWith(JSON.stringify({ label: uploadedLabel })));
        return JSON.stringify(uploadedGuidance);
      }
      if (options.responseConstraint.required[0] === "suggestedAddress") {
        assert.ok(prompt.includes(JSON.stringify({ address: originalAddress })));
        assert.ok(!prompt.includes(sample.requesterName));
        assert.deepEqual(options.responseConstraint.required, ["suggestedAddress", "noteEs"]);
        return JSON.stringify(addressProposal);
      }
      assert.ok(prompt.includes(sample.fieldContext));
      assert.ok(!prompt.includes(sample.requesterName) && !prompt.includes(sample.requesterAddress));
      assert.deepEqual(options.responseConstraint.required, ["explanationEs"]);
      return JSON.stringify(expected);
    },
    promptStreaming(messages, options) {
      const session = this;
      return new ReadableStream({
        async start(controller) {
          const text = await session.prompt(messages, options);
          controller.enqueue(text.slice(0, 18));
          controller.enqueue(text.slice(18));
          controller.close();
        },
      });
    },
    destroy() {},
  }));
  const chrome = {
    availability: async options => {
      assert.deepEqual(options.expectedInputs[0].languages, ["en", "es"]);
      assert.deepEqual(options.expectedOutputs[0].languages, ["es", "en"]);
      return "available";
    },
    create,
  };
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Local inference contacted a server."));
  globalThis.LanguageModel = chrome;
  globalThis.window = { LanguageModel: chrome };
  globalThis.dispatchEvent = event => {
    if (event.type === "form-bridge:nano-conversation") {
      conversation.push(event.detail);
      return;
    }
    assert.equal(event.type, "form-bridge:nano-activity");
    assert.deepEqual(Object.keys(event.detail), ["id", "action", "phase"]);
    activity.push(event.detail);
  };
  t.after(() => {
    delete globalThis.LanguageModel;
    delete globalThis.window;
    delete globalThis.dispatchEvent;
  });

  // Verify repeat requests and the source reported by the SDK.
  assert.equal(await library.deviceAvailability(), "available");
  const model = library.createAssistanceModel({ cloudFallback: false, config: {} });
  const events = { waitForDevice: true, onProgress() {}, onInference() {} };
  for (let run = 0; run < 2; run++) {
    const result = await library.getAssistance(model, events);
    assert.equal(result.source, "On device");
    assert.equal(result.explanationEs, expected.explanationEs);
    assert.equal(result.proposedAnswerEn, undefined);
    assert.ok(result.initializationMs >= 0 && result.inferenceMs >= 0);
  }
  const addressResult = await library.getAddressSuggestion(originalAddress, events);
  assert.equal(addressResult.source, "On device");
  assert.equal(addressResult.suggestedAddress, addressProposal.suggestedAddress);
  assert.equal(addressResult.noteEs, addressProposal.noteEs);
  const declaration = await library.translateDeclaration(sampleTextEs, events);
  assert.equal(declaration.source, "On device");
  assert.equal(declaration.translationEn, translationWithWord);
  const reading = await library.reviewDraftOnDevice(translationEn, events);
  assert.equal(reading.translationEs, sampleTextEs);
  assert.equal(reading.source, "On device");
  assert.deepEqual(await library.explainFieldLabel(uploadedLabel, events),
    [uploadedGuidance.titleEs, uploadedGuidance.explanationEs]);
  assert.equal(promptCalls, 6);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(create.mock.callCount(), 6);

  // A call creates one activity ID and updates that same ID on success or failure.
  assert.deepEqual(activity.filter(event => event.phase === "completed").map(event => event.action),
    ["explain", "explain", "address", "translate", "review", "explain"]);
  assert.deepEqual(activity.filter(event => event.phase === "started").map(event => event.id),
    activity.filter(event => event.phase === "completed").map(event => event.id));
  const exchange = conversation.filter(event => event.id === activity.find(event => event.action === "translate").id);
  assert.deepEqual(exchange.map(event => event.phase), ["started", "partial", "partial", "completed"]);
  assert.ok(exchange[0].prompt[0].text.includes(JSON.stringify({ text: sampleTextEs })));
  assert.equal(exchange[1].response + exchange[2].response, exchange[3].response);
  assert.deepEqual(JSON.parse(exchange[3].response), { translationEn: translationWithWord });
  assert.ok(performance.getEntriesByName("Form Bridge Nano translation: first fragment").length);
  assert.ok(performance.getEntriesByName("Form Bridge Nano translation: validated result").length);
  fail = true;
  await assert.rejects(library.translateDeclaration(sampleTextEs, events));
  assert.deepEqual(activity.slice(-2).map(event => [event.action, event.phase]),
    [["translate", "started"], ["translate", "failed"]]);
  assert.deepEqual(conversation.slice(-2).map(event => event.phase), ["started", "failed"]);
});

test("Form review batches across the real local adapter without contacting Firebase", async t => {
  const destination = { id: "country", value: "France", sources: ["Country of destination"] };
  const address = { id: "address", value: "Sample Street, Spain", sources: ["Enter your address in the destination country."] };
  const fields = [destination, ...Array.from({ length: 10 }, (_, index) => ({
    id: "response-" + index, value: "Sample answer", sources: ["Answer this question about your visit."],
  })), address, { id: "32R", value: "asdf", sources: ["Name"] }];
  const controller = new AbortController();
  const progress = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Form review sent answers to a server."));
  const chrome = {
    availability: async () => "available",
    async create(options) {
      assert.equal(options.signal, controller.signal);
      return {
        async prompt(messages, options) {
          // Inspect the actual Prompt API request, including cross-batch context and cancellation.
          assert.equal(options.signal, controller.signal);
          const prompt = messages[0].content[0].value;
          const source = JSON.parse(prompt.split("\n").at(-1));
          if (options.responseConstraint.required[0] === "rules") {
            assert.deepEqual(source, { page: 1, text: "Email Address (Optional)", fields: [{ id: "email", labels: ["Email Address"] }] });
            return JSON.stringify({ rules: [{ fieldId: "email", kind: "email", quote: source.text }] });
          }
          assert.deepEqual(options.responseConstraint.required, ["warnings"]);
          const { targets, otherCountryAnswers } = source;
          assert.deepEqual(otherCountryAnswers, [{ label: "Country of destination", value: "France" }]);
          const warnings = targets.some(target => target.id === address.id) ? [{
            id: address.id, evidence: "address in the destination country", message: "Comprueba el país de la dirección.",
          }] : [];
          // An unsupported warning may appear in the transcript but cannot enter the review results.
          if (targets.some(target => target.id === "32R")) {
            warnings.push({ id: "32R", evidence: "Name", message: "Please verify the destination address." });
          }
          return JSON.stringify({ warnings });
        },
        destroy() {},
      };
    },
  };
  globalThis.LanguageModel = chrome;
  globalThis.window = { LanguageModel: chrome };
  t.after(() => {
    delete globalThis.LanguageModel;
    delete globalThis.window;
  });
  const warnings = await library.reviewFormOnDevice(fields, {
    language: "es", signal: controller.signal, onProgress: (...batch) => progress.push(batch),
  });
  assert.deepEqual(warnings, [{ id: address.id, message: "Comprueba el país de la dirección." }]);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  const rules = await library.extractPdfRules([{ page: 1, text: "Email Address (Optional)" }],
    [{ id: "email", labels: ["Email Address"] }], { signal: controller.signal, onProgress() {} });
  assert.deepEqual(rules, [{ fieldId: "email", kind: "email", quote: "Email Address (Optional)", page: 1 }]);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Page naming uses local image batches and validates widget IDs and nearby evidence", async t => {
  const targets = Array.from({ length: 13 }, (_, index) => ({
    id: "F" + (index + 1), kind: "text", ...(index !== 12 && { sources: {
      pdfjs: [{ text: "Last name:", left: 80, top: 75, width: 80, height: 12 }],
      tesseract: [{ text: "Last narne:", left: 81, top: 76, width: 79, height: 11 }],
    } }),
  }));
  const mark = { bitmap: true };
  const seen = [];
  const chrome = {
    async availability(options) {
      assert.ok(options.expectedInputs.some(input => input.type === "image"));
      return "available";
    },
    async create(options) {
      assert.ok(options.expectedInputs.some(input => input.type === "image"));
      return {
        async prompt(messages, options) {
          const content = messages[0].content;
          assert.equal(content[1].value, mark);
          const batch = seen.at(-1);
          assert.ok(content[0].value.endsWith(JSON.stringify(batch)));
          // A visual ordering request also uses the bundled SDK's local image path.
          if (options.responseConstraint.required[0] === "order") {
            return JSON.stringify({ order: batch.toReversed().map(target => target.id) });
          }
          assert.deepEqual(options.responseConstraint.required, ["fields"]);
          const result = batch.map(({ id }) => ({ id, titleEs: "Apellido", titleEn: "Last name", evidence: "LAST NAME" }));
          if (batch[0].id === "F1") {
            // Simulate a duplicate ID, a name borrowed from another area, and missing evidence.
            result.push(result[0], { ...result[0], id: "F99" });
            result[1] = { id: "F2", titleEs: "Depósito", titleEn: "Deposit", evidence: "Direct deposit" };
            delete result[2].evidence;
          }
          return JSON.stringify({ fields: result });
        },
        destroy() {},
      };
    },
  };
  globalThis.LanguageModel = chrome;
  globalThis.window = { LanguageModel: chrome };
  globalThis.createImageBitmap = async blob => {
    assert.equal(blob.type, "image/png");
    return mark;
  };
  t.after(() => {
    delete globalThis.LanguageModel;
    delete globalThis.window;
    delete globalThis.createImageBitmap;
  });
  t.mock.method(globalThis, "fetch", async input => {
    assert.equal(input, "data:image/png;base64,AA==");
    return new Response(new Blob([new Uint8Array([0])], { type: "image/png" }));
  });
  const names = [];
  const batches = [];
  const activity = [];

  // Keep the real Firebase browser adapter in use while simulating the Chrome model's response.
  assert.equal(await library.pageNamingAvailability(), "available");
  await library.namePageFields([targets.slice(0, 12), targets.slice(12)], async batch => {
    const rendered = batch.map(target => ({ ...target, left: 120, top: 100 }));
    seen.push(rendered);
    return { data: "AA==", targets: rendered };
  }, {
    isCurrent: () => true,
    onBatch: (index, total) => batches.push([index, total]),
    onNames: batch => names.push(...batch),
    onNanoActivity: (detail, batch) => activity.push([detail.phase, batch.length]),
  });
  assert.deepEqual(batches, [[1, 2], [2, 2]]);
  assert.deepEqual(names.map(name => name.id), targets.slice(3).map(target => target.id));
  assert.deepEqual(activity, [["started", 12], ["completed", 12], ["started", 1], ["completed", 1]]);
  const order = await library.orderPageFields(targets.slice(0, 3), async batch => {
    seen.push(batch);
    return { data: "AA==", targets: batch };
  }, { isCurrent: () => true, onInference() {} });
  assert.deepEqual(order, ["F3", "F2", "F1"]);
  assert.ok(performance.getEntriesByName("Form Bridge Nano order: queue").length);
  assert.ok(performance.getEntriesByName("Form Bridge Nano order: validated result").length);
});

test("Cloud mode requires explicit project and App Check settings", () => {
  assert.equal(library.hasCloudConfig({}), false);
  assert.throws(() => library.createAssistanceModel({ cloudFallback: true, config: {} }), /App Check/);
});

test("The focused field is identified and explained before the next page batch", async t => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const order = [];
  const other = { id: "F17", reference: "topmostSubform[0].Page1[0].f1_13[0]", left: 481, top: 90, width: 270, height: 14,
    sources: { pdfjs: [{ text: "Other", left: 37, top: 91, width: 25, height: 10 }], tesseract: [] } };
  const chrome = {
    availability: async () => "available",
    async create() {
      return {
        async prompt(messages) {
          const prompt = messages[0].content[0].value;
          if (prompt.startsWith("Identify and explain only")) {
            const { target } = JSON.parse(prompt.slice(prompt.indexOf('{"target":')));
            assert.deepEqual(target, other);
            order.push("F17");
            return JSON.stringify({ understood: true, titleEs: "Otro · Texto adicional", titleEn: "Other · Additional text",
              explanationEs: "Esta casilla está en la fila rotulada «Other».", evidence: "Other" });
          }
          order.push(order.length ? "second batch" : "first batch");
          if (order.length === 1) {
            started.resolve();
            await release.promise;
          }
          return '{"fields":[]}';
        },
        destroy() {},
      };
    },
  };
  globalThis.LanguageModel = chrome;
  globalThis.window = { LanguageModel: chrome };
  globalThis.createImageBitmap = async () => ({});
  t.after(() => {
    delete globalThis.LanguageModel;
    delete globalThis.window;
    delete globalThis.createImageBitmap;
  });
  t.mock.method(globalThis, "fetch", async () => new Response(new Blob(["crop"], { type: "image/png" })));
  const snapshot = async targets => ({ data: "AA==", targets });
  const events = { isCurrent: () => true, onProgress() {}, onInference() {}, onBatch() {}, onNames() {} };
  const page = library.namePageFields([[{ id: "F1" }], [{ id: "F2" }]], snapshot, events);
  await started.promise;
  const focused = library.explainFieldCrop(other, snapshot, events, { formTitle: "U.S. Individual Income Tax Return" });
  release.resolve();
  assert.equal((await focused).titles.es, "Otro · Texto adicional");
  await page;
  assert.deepEqual(order, ["first batch", "F17", "second batch"]);
});

test("Cloud tasks require App Check before inference", async t => {
  const config = {
    firebase: { apiKey: "test-public-key", appId: "1:123:web:abcdef", projectId: "form-bridge-test" },
    enableAppCheckDebug: true,
  };
  const simulatedToken = "test-issued-app-check-token";
  const conversation = [];
  const globals = {
    self: globalThis,
    window: globalThis,
    location: { hostname: "127.0.0.1" },
    dispatchEvent: event => {
      assert.equal(event.type, "form-bridge:nano-conversation");
      assert.equal(event.detail.provider, "firebase");
      assert.ok(!JSON.stringify(event.detail).includes(simulatedToken));
      conversation.push(event.detail);
    },
  };
  Object.assign(globalThis, globals);
  t.after(() => {
    for (const key of Object.keys(globals)) delete globalThis[key];
    delete globalThis.FIREBASE_APPCHECK_DEBUG_TOKEN;
  });
  assert.equal(library.hasCloudConfig(config), true);
  globals.location.hostname = "example.com";
  assert.equal(library.hasCloudConfig(config), false);
  globals.location.hostname = "127.0.0.1";
  t.mock.method(console, "log", () => {});
  let exchangeAllowed = false;
  let exchanges = 0;
  let inferences = 0;

  // Use the real SDK with simulated App Check and Firebase HTTP endpoints.
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "content-firebaseappcheck.googleapis.com") {
      ++exchanges;
      assert.match(url.pathname, /:exchangeDebugToken$/);
      assert.ok(JSON.parse(options.body).debug_token);
      assert.ok(!options.body.includes("Ana López"));
      return exchangeAllowed ? Response.json({ token: simulatedToken, ttl: "3600s" }) : new Response(null, { status: 403 });
    }
    ++inferences;
    assert.equal(url.hostname, "firebasevertexai.googleapis.com");
    assert.match(url.pathname, /:generateContent$/);
    assert.equal(new Headers(options.headers).get("X-Firebase-AppCheck"), simulatedToken);
    const body = JSON.parse(options.body);
    if (body.generationConfig.responseJsonSchema.required[0] === "rules") {
      const [prompt] = body.contents[0].parts;
      const { page, text, fields } = JSON.parse(prompt.text.split("\n").at(-1));
      assert.equal(page, 2);
      assert.equal(text, "Email Address (Optional)");
      assert.deepEqual(fields, [{ id: "email", labels: ["Email Address"] }]);
      const result = JSON.stringify({ rules: [{ fieldId: "email", kind: "email", quote: text }] });
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: result }] } }] });
    }
    if (body.generationConfig.responseJsonSchema.required[0] === "warnings") {
      const [prompt] = body.contents[0].parts;
      assert.equal(body.contents[0].parts.length, 1);
      const { targets } = JSON.parse(prompt.text.split("\n").at(-1));
      const [field] = targets;
      assert.equal(field.value, "Sample Street, Spain");
      const warnings = [
        { id: field.id, evidence: "address in the destination country", message: "Comprueba el país de la dirección." },
        { id: "other", evidence: "address in the destination country", message: "Ignore this warning." },
      ];
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({ warnings }) }] } }] });
    }
    if (body.generationConfig.responseJsonSchema.required[0] === "order") {
      assert.equal(body.contents[0].parts[1].inlineData.mimeType, "image/png");
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: '{"order":["F2","F1"]}' }] } }] });
    }
    if (body.generationConfig.responseJsonSchema.required[0] === "understood") {
      assert.ok(body.contents[0].parts[0].text.endsWith(JSON.stringify({ label: "City" })));
      assert.ok(!options.body.includes("Ana López"));
      const explanation = JSON.stringify({ understood: true, titleEs: "Ciudad", explanationEs: "Escribe el nombre de la ciudad." });
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: explanation }] } }] });
    }
    if (body.generationConfig.responseJsonSchema.required[0] === "translationEs") {
      assert.ok(body.contents[0].parts[0].text.endsWith(JSON.stringify({ text: translationEn })));
      const translation = JSON.stringify({ translationEs: sampleTextEs });
      return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: translation }] } }] });
    }
    assert.ok(body.contents[0].parts[0].text.includes(JSON.stringify({ text: sampleTextEs })));
    assert.deepEqual(body.generationConfig.responseJsonSchema.required, ["translationEn"]);
    return Response.json({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify({ translationEn }) }] } }] });
  });

  // A rejected exchange must stop inference. A valid cached token must cover retries.
  const events = { onInference() {} };
  const fields = [{ id: "address", value: "Sample Street, Spain", sources: ["Enter your address in the destination country."] }];
  const signal = new AbortController().signal;
  const progress = [];
  const reviewOptions = { language: "es", signal, onProgress: (...batch) => progress.push(batch) };
  await assert.rejects(library.reviewFormWithFirebase(fields, config, reviewOptions), /App Check could not verify/);
  await assert.rejects(library.translateWithFirebase(sampleTextEs, config, events), /App Check could not verify/);
  assert.equal(inferences, 0);
  assert.equal(conversation.length, 0);
  exchangeAllowed = true;
  for (let i = 0; i < 2; i++) {
    const result = await library.translateWithFirebase(sampleTextEs, config, events);
    assert.equal(result.source, "Cloud");
    assert.equal(result.translationEn, translationEn);
  }
  const reading = await library.reviewDraftWithFirebase(translationEn, config, events);
  assert.equal(reading.translationEs, sampleTextEs);
  assert.equal(reading.source, "Cloud");
  assert.deepEqual(await library.explainFieldLabelWithFirebase("City", config, events),
    ["Ciudad", "Escribe el nombre de la ciudad."]);
  const targets = [{ id: "F1" }, { id: "F2" }];
  assert.deepEqual(await library.orderPageFieldsWithFirebase(targets, async fields => ({ data: "AA==", targets: fields }),
    config, { ...events, isCurrent: () => true }), ["F2", "F1"]);
  assert.deepEqual(await library.reviewFormWithFirebase(fields, config, reviewOptions),
    [{ id: "address", message: "Comprueba el país de la dirección." }]);
  assert.deepEqual(progress, [[1, 1]]);
  const rules = await library.extractPdfRules([{ page: 2, text: "Email Address (Optional)" }],
    [{ id: "email", labels: ["Email Address"] }], { ...reviewOptions, config });
  assert.deepEqual(rules, [{ fieldId: "email", kind: "email", quote: "Email Address (Optional)", page: 2 }]);
  assert.equal(exchanges, 3);
  assert.equal(inferences, 7);
  assert.equal(conversation.filter(event => event.phase === "completed").length, 7);
});

test("Unavailable browser models and incomplete responses are detected", async () => {
  assert.equal(await library.deviceAvailability(), "unavailable");
  assert.throws(() => parseAssistance('{"explanationEs":" "}'), /usable explanation/);
  assert.equal(parseFieldGuidance('{"understood":false,"titleEs":"","explanationEs":""}'), undefined);
  assert.throws(() => parseFieldGuidance('{"understood":true,"titleEs":"Nombre"}'), /usable field guidance/);
});

test("A country field never shows an inferred postal code or country code", () => {
  const label = "16. Expedido por (país)/Issued by (country):";
  assert.ok(buildFieldGuidancePrompt(label).endsWith(JSON.stringify({ label })));
  const guidance = {
    understood: true,
    titleEs: "País emisor",
    explanationEs: "Escribe el nombre del país que lo expidió.",
  };
  assert.deepEqual(parseFieldGuidance(JSON.stringify(guidance), label), [guidance.titleEs, guidance.explanationEs]);
  const wrongPostal = JSON.stringify({ ...guidance, explanationEs: "Ingrese el código postal del país." });
  const wrongCountryCode = JSON.stringify({ ...guidance, explanationEs: "Use el código de país ISO 3166." });
  for (const field of [label, "(country):"]) {
    assert.equal(parseFieldGuidance(wrongPostal, field), undefined);
    assert.equal(parseFieldGuidance(wrongCountryCode, field), undefined);
  }
  assert.ok(parseFieldGuidance(wrongPostal, "ZIP code"));
  assert.ok(parseFieldGuidance(wrongCountryCode, "ISO country code"));
  const context = { formTitle: "Application for Schengen Visa", section: "Travel document" };
  assert.ok(buildFieldGuidancePrompt(label, context).endsWith(JSON.stringify({ label, context })));
  const summary = "El formulario sirve para solicitar un visado Schengen.";
  assert.deepEqual(parseFieldGuidance(JSON.stringify({ ...guidance, formSummaryEs: summary }), label, context),
    [guidance.titleEs, guidance.explanationEs, summary]);
  const city = { understood: true, titleEs: "Ciudad", explanationEs: "Escribe el nombre de la ciudad." };
  const fieldOnly = JSON.stringify({ ...city, formSummaryEs: "Este campo solicita el estado asociado al solicitante del formulario." });
  assert.deepEqual(parseFieldGuidance(fieldOnly, "City", context), [city.titleEs, city.explanationEs]);
  assert.deepEqual(parseFieldGuidance(JSON.stringify({ ...city, formSummaryEs: summary }), "City",
    { ...context, includeFormSummary: false }), [city.titleEs, city.explanationEs]);
  assert.equal(parseFieldGuidance(wrongPostal, label, { nearbyText: ["Postal code"] }), undefined);
});

test("Guidance uses the Spanish terms when the model repeats the form's English terms", () => {
  assert.equal(parseAssistance('{"explanationEs":"Lender, en lugar del borrower."}'),
    "Prestamista, en lugar del prestatario.");
});

test("Requester details retain names, punctuation, and address line breaks", () => {
  assert.equal(formatRequester(sample.requesterName, sample.requesterAddress),
    "Biblioteca Ejemplo\n24 Oak Street, Springfield, MA 01103");
  assert.equal(formatRequester("  Asociación José Martí  ", "  24 Oak St., Suite 2\n  Springfield, MA 01103  "),
    "Asociación José Martí\n24 Oak St., Suite 2\n  Springfield, MA 01103");
  assert.throws(() => formatRequester("", sample.requesterAddress), /Enter both/);
});

test("Address suggestions preserve street numbers, unit numbers, and ZIP codes", () => {
  assert.deepEqual(parseAddressSuggestion(JSON.stringify(addressProposal), originalAddress), addressProposal);
  const changes = [["24", "42"], ["2B", "2C"], ["01103", "01104"], ["01103", "01103-1234"]];
  for (const [before, after] of changes) {
    const changed = { ...addressProposal, suggestedAddress: addressProposal.suggestedAddress.replace(before, after) };
    assert.throws(() => parseAddressSuggestion(JSON.stringify(changed), originalAddress), /changed or added a number/);
  }
});

test("Declaration review reports the exact numeric differences and keeps the draft", () => {
  assert.equal(parseDeclarationTranslation(JSON.stringify({ translationEn: translationWithWord })), translationWithWord);
  assert.deepEqual(reviewDeclarationNumbers(sampleTextEs, translationEn), { missing: [], extra: [] });
  assert.deepEqual(reviewDeclarationNumbers(sampleTextEs, translationEn.replace("May 14", "May 15")),
    { missing: ["14"], extra: ["15"] });
  assert.deepEqual(reviewDeclarationNumbers(sampleTextEs, translationEn.replace("10:30", "10:00")),
    { missing: ["10:30"], extra: ["10:00"] });
  assert.deepEqual(reviewDeclarationNumbers("3, 4, 4", "4, 3, 4"),
    { missing: [], extra: [], order: { expected: ["3", "4", "4"], found: ["4", "3", "4"] } });
  assert.deepEqual(reviewDeclarationNumbers("3, 4, 4", "3, 4"), { missing: ["4"], extra: [] });
});

test("A word-to-digit correction requires one matching count in the correct position", () => {
  const report = reviewDeclarationNumbers(sampleTextEs, translationWithWord);
  assert.deepEqual(report.correction, { written: "two", replacement: "2", draft: translationEn });
  assert.equal(reviewDeclarationNumbers("El día 3 recibí 2 sobres.", "Two envelopes arrived on the 3.").correction, undefined);
  assert.equal(reviewDeclarationNumbers("Recibí 2 sobres.", "I got two large and two small envelopes.").correction, undefined);
  assert.equal(reviewDeclarationNumbers("Recibí 2 sobres.", "I got twenty-two envelopes.").correction, undefined);
  assert.equal(reviewDeclarationNumbers("Recibí 2 sobres.", "I got twenty two envelopes.").correction, undefined);
  assert.equal(reviewDeclarationNumbers("Recibí 2 sobres.", "I got two hundred envelopes.").correction, undefined);
  assert.equal(reviewDeclarationNumbers("Recibí 2 sobres.", "I got three envelopes.").correction, undefined);
});

test("Time review removes an inferred AM or PM while preserving sentence punctuation", () => {
  const draftWithAM = translationEn.replace("10:30.", "10:30 AM.");
  const report = reviewDeclarationTimes(sampleTextEs, draftWithAM);
  assert.deepEqual(report.differences, [{ before: "10:30", after: "10:30 AM" }]);
  assert.deepEqual(report.correction, { written: "10:30 AM", replacement: "10:30", draft: translationEn });
  assert.deepEqual(reviewDeclarationTimes("A las 10:30.", "At 10:30 PM.").correction?.draft, "At 10:30.");
});

test("Time review respects source qualifiers and flags changed or omitted qualifiers", () => {
  assert.deepEqual(reviewDeclarationTimes("A las 10:30 a. m.", "At 10:30 AM.").differences, []);
  assert.deepEqual(reviewDeclarationTimes("A las 10:30 de la mañana.", "At 10:30 in the morning.").differences, []);
  assert.deepEqual(reviewDeclarationTimes("A las 10:30 de la mañana.", "At 10:30 PM.").differences,
    [{ before: "10:30 de la mañana", after: "10:30 PM" }]);
  assert.deepEqual(reviewDeclarationTimes("A las 10:30 PM.", "At 10:30.").differences,
    [{ before: "10:30 PM", after: "10:30" }]);
  assert.equal(reviewDeclarationTimes("Por la mañana, a las 10:30.", "At 10:30 AM.").correction, undefined);
  assert.deepEqual(reviewDeclarationTimes("A las 18:45.", "At 6:45 PM.").differences, []);
});
