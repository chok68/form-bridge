import { nanoActivityEvent } from "../nano/nano-feedback.mjs";

let workerPromise;
let nextScan = 0;

/**
 * Use a single browser worker with engines and language files served by the app.
 * @returns {Promise<object>} The initialized Tesseract worker.
 */
function getWorker() {
  workerPromise ??= import("/ocr/tesseract.esm.min.js").then(async ({ default: tesseract }) => {
    const worker = await tesseract.createWorker(["eng", "spa"], tesseract.OEM.LSTM_ONLY, {
      workerPath: "/ocr/worker.min.js",
      corePath: "/ocr/core",
      langPath: "/ocr/lang",
      workerBlobURL: false,
      errorHandler: () => {},
    });
    await worker.setParameters({ tessedit_pageseg_mode: tesseract.PSM.AUTO });
    return worker;
  }).catch(error => {
    workerPromise = undefined;
    throw error;
  });
  return workerPromise;
}

/**
 * Convert reliable OCR line bounds back to the PDF.js scale-1 coordinates.
 * @param {object} data - Tesseract recognition output.
 * @param {number} scale - Render scale used for the scanned canvas.
 * @returns {object[]} Positioned printed text spans.
 */
export function ocrTextSpans(data, scale) {
  // Separate widely spaced words so table columns retain independent labels.
  const lines = (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines));
  return lines.flatMap(line => {
    if (line.confidence < 55) return [];
    const groups = [];
    for (const word of line.words) {
      const last = groups.at(-1);
      const height = word.bbox.y1 - word.bbox.y0;
      if (!last || word.bbox.x0 - last.at(-1).bbox.x1 > Math.max(14, height * 1.7)) groups.push([word]);
      else last.push(word);
    }
    return groups.map(words => {
      const left = words[0].bbox.x0;
      const top = Math.min(...words.map(word => word.bbox.y0));
      const right = Math.max(...words.map(word => word.bbox.x1));
      const bottom = Math.max(...words.map(word => word.bbox.y1));
      return { left: left / scale, top: top / scale, width: (right - left) / scale, height: (bottom - top) / scale,
        text: words.map(word => word.text).join(" ") };
    }).filter(span => span.width > 0 && span.height > 0 && /\p{L}{2}/u.test(span.text));
  });
}

/**
 * Keep PDF.js text wherever it already covers a recognized OCR span.
 * @param {object[]} printed - Positioned text from PDF.js.
 * @param {object[]} scanned - Positioned text recovered by Tesseract.
 * @returns {object[]} PDF text with OCR results from otherwise unrepresented positions.
 */
export function mergePageText(printed, scanned) {
  return printed.concat(scanned.filter(span => !printed.some(other => {
    const width = Math.min(span.left + span.width, other.left + other.width) - Math.max(span.left, other.left);
    const height = Math.min(span.top + span.height, other.top + other.height) - Math.max(span.top, other.top);
    return width >= Math.min(span.width, other.width) * .45 && height >= Math.min(span.height, other.height) * .55;
  })));
}

/**
 * Read a page on the device without rasterizing editable annotations.
 * @param {object} page - The PDF.js page being scanned.
 * @param {number} annotationMode - The annotation mode that excludes editable widgets.
 * @returns {Promise<object[]>} Positioned OCR text.
 */
export async function recognizePage(page, annotationMode) {
  const base = page.getViewport({ scale: 1 });
  const scale = 1800 / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const [worker] = await Promise.all([
    getWorker(),
    page.render({ canvas, viewport, annotationMode }).promise,
  ]);
  const { data } = await worker.recognize(canvas, {}, { blocks: true });
  return ocrTextSpans(data, scale);
}

/**
 * Scan each page once as it is visited, keeping the viewer responsive and the worker serial.
 * @param {object} ui - Region highlight, status, and retry controls.
 * @param {object} copy - Viewer locale and message helpers.
 * @param {function(object,object[]):boolean} onRead - Apply OCR and report whether it added guide obstacles.
 * @param {function(object):Promise<object[]>} read - Render and recognize a page.
 * @param {function():void} onChange - Refresh actions that depend on OCR completion.
 * @returns {object} Page selection, status refresh, and state query.
 */
export function createOcrPanel(ui, copy, onRead, read, onChange = () => {}) {
  const states = new WeakMap();
  let active;
  let queue = Promise.resolve();
  const labels = {
    queued: "Tesseract is waiting to read this page.",
    started: "Tesseract is reading the highlighted page.",
    completed: "Tesseract finished reading the page.",
    empty: "Tesseract found no readable text.",
    failed: "Tesseract could not read the page.",
  };

  /** Keep the highlight and status tied to the displayed page only. */
  function refresh() {
    const state = states.get(active);
    ui.paper.setAttribute("data-ocr-active", String(state?.phase === "started"));
    ui["ocr-status"].hidden = !state;
    ui["ocr-retry"].hidden = state?.phase !== "failed";
    if (state) copy.message(ui["ocr-status"], labels[state.phase]);
  }

  /**
   * Apply scanned text once and only while its page is displayed.
   * @param {object} page - Source PDF.js page.
   * @param {object} state - OCR phase and any recognized spans.
   */
  function apply(page, state) {
    if (active !== page || !state.spans?.length || state.applied) return;
    state.addedGuideText = onRead(page, state.spans);
    state.applied = true;
  }

  /**
   * Queue a page scan without blocking PDF rendering.
   * @param {object} page - The newly displayed page or a failed page to retry.
   */
  function schedule(page) {
    const state = { phase: "queued" };
    states.set(page, state);
    refresh();
    onChange();
    queue = queue.then(async () => {
      if (active !== page) {
        states.delete(page);
        return;
      }
      const id = "ocr-" + ++nextScan;
      /** Announce the scan phase and update its progress region. @param {string} phase - Current phase. */
      function progress(phase) {
        state.phase = phase;
        refresh();
        if (active === page) onChange();
        const detail = { id, action: "ocr", phase, addedGuideText: state.addedGuideText };
        globalThis.dispatchEvent?.(new CustomEvent(nanoActivityEvent, { detail }));
      }
      progress("started");
      try {
        state.spans = await read(page);
        apply(page, state);
        progress(state.spans.length ? "completed" : "empty");
      } catch {
        progress("failed");
      }
    });
  }
  ui["ocr-retry"].addEventListener("click", () => {
    if (states.get(active)?.phase === "failed") schedule(active);
  });

  /**
   * Synchronize the scan with page and document navigation.
   * @param {object|undefined} page - The visible PDF.js page.
   */
  function select(page) {
    active = page;
    const state = states.get(page);
    refresh();
    if (state) apply(page, state);
    else if (page) schedule(page);
  }

  return { select, refresh, status: () => states.get(active)?.phase };
}
