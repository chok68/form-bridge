import { loadCloudConfig } from "./declaration-panel.mjs";

const missingTitleThreshold = 3;
const emptyBounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };

/**
 * Offer local page analysis and consent-based cloud ordering when local vision is unavailable.
 * @param {Record<string,HTMLElement>} ui - Viewer elements indexed by ID.
 * @param {object} copy - Localized viewer messages.
 * @param {function(object,object[]):number} applyNames - Apply validated names to the originating page.
 * @param {function():Promise<object>} loadSdk - Load the Firebase browser SDK.
 * @param {function(object[]):void} showActiveFields - Replace the marks with the current batch's widgets.
 * @param {function(string,boolean):void} onOrderResult - Announce whether a new order was applied.
 * @param {function():Promise<object>} loadConfig - Public Firebase settings for the viewer.
 * @returns {object} The page-naming controls.
 */
export function createPageNamePanel(ui, copy, applyNames, loadSdk = () => import("../nano-assistance.mjs"),
  showActiveFields = () => {}, onOrderResult = () => {}, loadConfig = loadCloudConfig) {
  const panel = ui["page-naming"];
  const button = ui["name-page-fields"];
  const orderButton = ui["order-page-fields"];
  const status = ui["page-naming-status"];
  const notes = new WeakMap();
  const { message } = copy;
  let selected;
  let running;
  let sdk;
  let preparation;
  let ready;
  let cloudConfig;

  /** Keep controls and progress tied to the selected page. */
  function refresh() {
    const count = selected?.targets.length ?? 0;
    const note = selected && notes.get(selected.page);
    const enough = count >= missingTitleThreshold;
    const canOrder = (selected?.editableCount ?? 0) > 1;
    const useCloud = !ready && Boolean(cloudConfig);
    panel.hidden = !selected;
    button.hidden = false;
    orderButton.hidden = !canOrder;
    message(orderButton, useCloud ? "Order fields with Firebase" : "Order fields with Nano");
    orderButton.disabled = !canOrder || (!ready && !useCloud) || Boolean(running) || Boolean(selected?.locked);
    button.disabled = !enough || ready !== true || Boolean(running) || Boolean(selected?.locked) || Boolean(selected?.waitingForOcr);
    if (panel.hidden) return;
    if (note) message(status, ...note);
    else if (selected.unavailable) message(status, selected.unavailable);
    else if (canOrder && useCloud) message(status, "Firebase can suggest a field order with your approval.");
    else if (canOrder && ready === undefined) message(status, "Checking on-device image support…");
    else if (canOrder && !ready) message(status, "Page naming needs a local Chrome model that accepts images.");
    else if (!count) message(status, "This page has no editable fields waiting for a name.");
    else if (!enough) message(status, "{0} unnamed fields. Page identification starts at three.", count);
    else if (selected.waitingForOcr) message(status, "Waiting for Tesseract before comparing labels with Nano.");
    else if (ready === undefined) message(status, "Checking on-device image support…");
    else if (!ready) message(status, "Page naming needs a local Chrome model that accepts images.");
    else message(status, "{0} fields without names. Page crops are processed on this device.", count);
  }

  /** Check availability before the click that authorizes browser model initialization. */
  async function prepare() {
    try {
      sdk = await loadSdk();
      const [availability, config] = await Promise.all([
        sdk.pageNamingAvailability().catch(() => "unavailable"), loadConfig().catch(() => ({})),
      ]);
      ready = ["available", "downloadable", "downloading"].includes(availability);
      if (sdk.hasCloudConfig?.(config)) cloudConfig = config;
    } catch {
      ready = false;
    }
    refresh();
  }

  /** Name fields from the current page and stop taking new batches when the page changes. */
  async function run() {
    if (button.disabled) return;
    const { page, targets, createSnapshot, aspectRatio } = selected;
    running = page;
    let count = 0;
    /**
     * Record the progress or outcome against the same PDF.js page.
     * @param {string} key - The localized message template.
     * @param {...(string|number)} values - Template values.
     */
    function progress(key, ...values) {
      notes.set(page, [key, ...values]);
      refresh();
    }
    progress("Preparing the on-device model…");
    try {
      const byId = new Map(targets.map(target => [target.id, target.field]));
      const input = targets.map(({ field, ...target }) => target);
      await sdk.namePageFields(groupPageTargets(input, aspectRatio), createSnapshot(), {
        isCurrent: () => selected?.page === page,
        shouldName: id => selected?.targets.some(target => target.id === id && !selected.isFocused?.(target.field)),
        onProgress: fraction => progress("Downloading the model… {0}%", Math.round(fraction * 100)),
        onBatch: (index, total, batch) => {
          showActiveFields(batch.map(target => byId.get(target.id)));
          progress("Identifying fields · Batch {0} of {1}", index, total);
        },
        onNames: names => {
          showActiveFields([]);
          const proposals = names.map(name => ({ field: byId.get(name.id), titles: name.titles }));
          count += applyNames(page, proposals);
        },
      });
      if (selected?.page !== page && !count) notes.delete(page);
      else progress(count ? "Nano suggested names for {0} fields on this page." : "Nano could not identify these field names.", count);
    } catch {
      progress(count ? "Nano suggested {0} names before the analysis stopped." : "Could not analyze this page on the device.", count);
    } finally {
      showActiveFields([]);
      running = undefined;
      refresh();
    }
  }
  button.addEventListener("click", run);
  orderButton.addEventListener("click", orderPage);

  /** Analyze all editable widgets on the page in one marked image. */
  async function orderPage() {
    if (orderButton.disabled) return;
    const useCloud = !ready;
    if (useCloud && !globalThis.confirm(copy.t("Send a page image, field positions, and nearby printed text to Firebase for ordering? The image can include information printed on the page."))) return;
    const { page, createSnapshot, createOrder } = selected;
    const { targets, apply } = createOrder();
    const isCurrent = () => selected?.page === page;
    let applied = false;
    /** @param {string} key - Status text. @param {...number} values - Message values. */
    function progress(key, ...values) {
      if (!isCurrent()) return;
      notes.set(page, [key, ...values]);
      refresh();
    }
    running = page;
    progress(useCloud ? "Preparing the Firebase request…" : "Preparing the on-device model…");
    try {
      const events = {
        isCurrent,
        onProgress: fraction => progress("Downloading the model… {0}%", Math.round(fraction * 100)),
        onInference: () => progress(useCloud ? "Firebase is reading the field order…" : "Nano is reading the field order…"),
      };
      const order = await (useCloud
        ? sdk.orderPageFieldsWithFirebase(targets, createSnapshot(), cloudConfig, events)
        : sdk.orderPageFields(targets, createSnapshot(), events));
      applied = Boolean(isCurrent() && order && apply(order));
    } catch {
      // Treat a model error as an unavailable suggestion and keep the current order.
    } finally {
      running = undefined;
      // The toast stays visible even if focusing the first field scrolls the inline status out of view.
      if (isCurrent()) {
        const key = useCloud
          ? applied ? "Firebase organized the fields to guide you through the form."
            : "Firebase could not determine the field order. The visual order remains available."
          : applied ? "Nano organized the fields to guide you through the form."
            : "Nano could not determine the field order. The visual order remains available.";
        notes.set(page, [key]);
        onOrderResult(key, applied);
      } else notes.delete(page);
      refresh();
    }
  }

  /**
   * Show page naming once PDF.js has processed the current page.
   * @param {object|undefined} context - The active page, unresolved widgets, and image renderer.
   */
  function select(context) {
    if (running && selected?.page !== context?.page) showActiveFields([]);
    selected = context;
    if ((context?.targets.length ?? 0) >= missingTitleThreshold || (context?.editableCount ?? 0) > 1) preparation ??= prepare();
    refresh();
  }

  return { select };
}

/**
 * Express a widget or text fragment relative to the complete PDF page.
 * @param {object} box - Rectangle in page points.
 * @param {object} viewport - The full PDF page at the same scale.
 * @returns {object} Coordinates in a 0–1000 page grid.
 */
export function normalizePageBox(box, viewport) {
  return {
    left: Math.round(1000 * box.left / viewport.width), top: Math.round(1000 * box.top / viewport.height),
    width: Math.round(1000 * box.width / viewport.width), height: Math.round(1000 * box.height / viewport.height),
  };
}

/**
 * Expand a region to include a widget.
 * @param {object} region - Current bounds in normalized page coordinates.
 * @param {object} widget - Position and size in the same coordinates.
 * @returns {object} Bounds that contain both.
 */
function includeWidget(region, widget) {
  return {
    left: Math.min(region.left, widget.left),
    top: Math.min(region.top, widget.top),
    right: Math.max(region.right, widget.left + widget.width),
    bottom: Math.max(region.bottom, widget.top + widget.height),
  };
}

/**
 * Reserve room for nearby row and column captions.
 * @param {object} bounds - Widget bounds in normalized page coordinates.
 * @returns {object} The region expanded within the page.
 */
function paddedRegion(bounds) {
  return {
    left: Math.max(0, bounds.left - 100), right: Math.min(1000, bounds.right + 75),
    top: Math.max(0, bounds.top - 62), bottom: Math.min(1000, bounds.bottom + 36),
  };
}

/**
 * Group nearby widgets so each image can zoom in on one part of the page.
 * @param {object[]} targets - IDs and widget boxes normalized to 0–1000.
 * @param {number} aspectRatio - The page width divided by its height.
 * @returns {object[][]} Batches of up to 12 widgets in reading order.
 */
export function groupPageTargets(targets, aspectRatio = 1) {
  const regions = [];
  for (const widget of targets.toSorted((a, b) => a.top - b.top || a.left - b.left)) {
    // A wide or tall widget may take up more of a crop on its own.
    const region = regions.find(candidate => {
      const bounds = includeWidget(candidate.bounds, widget);
      const crop = paddedRegion(bounds);
      // Include additional rows when the width already determines the crop's scale.
      const fitsSquare = crop.bottom - crop.top <= (crop.right - crop.left) * aspectRatio;
      return candidate.widgets.length < 12 &&
        bounds.right - bounds.left <= Math.max(520, candidate.bounds.right - candidate.bounds.left, widget.width) &&
        (fitsSquare || bounds.bottom - bounds.top <= Math.max(180, candidate.bounds.bottom - candidate.bounds.top, widget.height));
    });
    if (region) {
      region.widgets.push(widget);
      region.bounds = includeWidget(region.bounds, widget);
    } else {
      regions.push({ widgets: [widget], bounds: includeWidget(emptyBounds, widget) });
    }
  }
  return regions.map(region => region.widgets);
}

/**
 * Center a crop on its target and keep it within the page where possible.
 * @param {number} middle - Center of the target area in PDF points.
 * @param {number} pageLength - Page width or height in PDF points.
 * @param {number} side - Length of the square crop in PDF points.
 * @returns {number} Crop origin along this axis.
 */
function cropStart(middle, pageLength, side) {
  if (side >= pageLength) return (pageLength - side) / 2;
  return Math.max(0, Math.min(pageLength - side, middle - side / 2));
}

/**
 * Render marked crops at Nano's square input size, with editable annotations disabled.
 * @param {object} page - The PDF.js page being analyzed.
 * @param {number} annotationMode - PDF.js annotation mode that excludes editable values.
 * @param {boolean} includeSources - Expand a single-field crop to contain its row and nearby evidence.
 * @returns {function(object[]):Promise<{data:string,targets:object[]}>} PNG data and crop-relative widgets.
 */
export function createPageSnapshot(page, annotationMode, includeSources = false) {
  const base = page.getViewport({ scale: 1 });
  const size = 768;

  /**
   * Render the document directly at crop resolution and translate its widget coordinates.
   * @param {object[]} batch - The widget IDs and normalized page positions to mark.
   * @param {string} [timingLabel] - Prefix for optional PDF rendering and encoding measurements.
   * @returns {Promise<{data:string,targets:object[]}>} The PNG and positions in the square.
   */
  return async function snapshot(batch, timingLabel) {
    const renderStart = performance.now();
    // Leave space for captions above and beside the widgets, including table headers.
    const area = includeSources ? batch.flatMap(target =>
      [target, ...(target.sources?.pdfjs ?? []), ...(target.sources?.tesseract ?? [])]) : batch;
    const bounds = paddedRegion(area.reduce(includeWidget, emptyBounds));
    const left = bounds.left * base.width / 1000;
    const right = bounds.right * base.width / 1000;
    const top = bounds.top * base.height / 1000;
    const bottom = bounds.bottom * base.height / 1000;
    const side = Math.max(right - left, bottom - top);
    const scale = size / side;
    const offsetX = cropStart((left + right) / 2, base.width, side) * scale;
    const offsetY = cropStart((top + bottom) / 2, base.height, side) * scale;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    await page.render({ canvas, viewport, transform: [1, 0, 0, 1, -offsetX, -offsetY], annotationMode }).promise;

    // Draw IDs in the same coordinate space described to Nano.
    const context = canvas.getContext("2d");
    context.font = "bold 12px sans-serif";
    context.textBaseline = "top";
    context.lineWidth = 1.5;
    context.strokeStyle = "#6426d9";
    const toRelative = value => Math.round(value * 1000 / size);
    /** Project a page rectangle into the rendered crop. @param {object} box - Normalized page rectangle. */
    function localBox(box) {
      return {
        left: box.left * viewport.width / 1000 - offsetX, top: box.top * viewport.height / 1000 - offsetY,
        width: box.width * viewport.width / 1000, height: box.height * viewport.height / 1000,
      };
    }
    /** Express a crop rectangle as 0–1000 coordinates. @param {object} box - Crop pixels. */
    function normalizedCropBox(box) {
      return Object.fromEntries(Object.entries(box).map(([key, value]) => [key, toRelative(value)]));
    }
    /** Keep only the part of the source visible in the crop. @param {object} fragments - One engine's fragments. */
    function visibleFragments(fragments) {
      return fragments.flatMap(fragment => {
        const box = localBox(fragment);
        if (box.left < -2 || box.top < -2 || box.left + box.width > size + 2 || box.top + box.height > size + 2) return [];
        return [{ text: fragment.text, ...normalizedCropBox(box) }];
      });
    }
    const targets = batch.map(target => {
      const box = localBox(target);
      const { left: x, top: y, width, height } = box;
      const tagWidth = Math.ceil(context.measureText(target.id).width) + 6;
      const tagX = Math.max(0, Math.min(size - tagWidth, x + width - tagWidth));
      const tagY = Math.max(0, Math.min(y, size - 14));
      context.strokeRect(x, y, width, height);
      context.fillStyle = "#6426d9";
      context.fillRect(tagX, tagY, tagWidth, 14);
      context.fillStyle = "#fff";
      context.fillText(target.id, tagX + 3, tagY + 1);
      const { sources, ...widget } = target;
      const visible = sources && { pdfjs: visibleFragments(sources.pdfjs), tesseract: visibleFragments(sources.tesseract) };
      return { ...widget, ...normalizedCropBox(box), ...(visible && { sources: visible }) };
    });
    const encodeStart = performance.now();
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (timingLabel) {
      performance.measure(`${timingLabel}: PDF rendering and markers`, { start: renderStart, end: encodeStart });
      performance.measure(`${timingLabel}: PNG and Base64 encoding`, { start: encodeStart });
    }
    return { data, targets };
  };
}
