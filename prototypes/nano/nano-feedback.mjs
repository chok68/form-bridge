export const nanoActivityEvent = "form-bridge:nano-activity";

const messages = {
  explain: ["Nano is explaining the field.", "Nano explained the field.", "Nano could not explain the field."],
  address: ["Nano is reviewing the address.", "Nano reviewed the address.", "Nano could not review the address."],
  translate: ["Nano is translating the response.", "Nano translated the response.", "Nano could not translate the response."],
  review: ["Nano is reviewing the draft in Spanish.", "Nano reviewed the draft in Spanish.", "Nano could not review the draft."],
  "page-names": ["Nano is identifying the marked fields.", "Nano analyzed the marked fields.", "Nano could not analyze the marked fields."],
  ocr: ["Tesseract is reading the highlighted page.", "Tesseract finished reading the page.",
    "Tesseract could not read the page.", "Tesseract found no readable text."],
};

/**
 * Create the same decorative Nano badge for notices and field markers.
 * @returns {HTMLSpanElement} An icon hidden from assistive technology.
 */
export function createNanoIcon() {
  const icon = document.createElement("span");
  icon.className = "nano-icon";
  icon.textContent = "✨";
  icon.setAttribute("aria-hidden", "true");
  return icon;
}

/**
 * Show one short notification per Nano call and update it when inference finishes.
 * @param {HTMLElement} container - The live region that displays notifications.
 * @param {function(string):string} translate - The active interface's translation function.
 * @returns {function(string,string=,string=):void} Show a temporary notice with an optional stage and icon.
 */
export function mountNanoToasts(container, translate = text => text) {
  const visible = new Map();

  /**
   * Display a local inference event without exposing its prompt or result.
   * @param {CustomEvent} event - The Nano request ID, operation, and stage.
   */
  function show({ detail }) {
    const message = messages[detail?.action]?.[["started", "completed", "failed", "empty"].indexOf(detail.phase)];
    if (!message) return;
    display(detail.id, message, detail.phase, detail.action);
  }

  /**
   * Create or update a notice and remove it after the operation finishes.
   * @param {number|symbol} id - The notice's identity.
   * @param {string} message - The message key in the current locale.
   * @param {string} phase - The operation's stage.
   * @param {string} action - The operation that determines the icon.
   */
  function display(id, message, phase, action) {
    let toast = visible.get(id);
    if (!toast) {
      const node = document.createElement("div");
      const text = document.createElement("span");
      node.className = "nano-toast";
      const icon = createNanoIcon();
      if (action === "ocr") {
        icon.className += " ocr-icon";
        icon.textContent = "OCR";
      } else if (action === "download") {
        icon.classList.add("download-icon");
        icon.textContent = "✓";
      }
      node.append(icon, text);
      container.append(node);
      toast = { node, text };
      visible.set(id, toast);
    }
    toast.node.dataset.stage = phase;
    toast.text.textContent = translate(message);
    if (phase === "started") return;
    setTimeout(() => {
      toast.node.remove();
      visible.delete(id);
    }, 4200);
  }

  globalThis.addEventListener?.(nanoActivityEvent, show);
  return (message, phase = "completed", action = "download") => display(Symbol(), message, phase, action);
}
