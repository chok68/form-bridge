export const nanoActivityEvent = "form-bridge:nano-activity";
export const nanoConversationEvent = "form-bridge:nano-conversation";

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
 * @returns {function(string,string=,string=,HTMLDialogElement=):void} Show a temporary notice.
 */
export function mountNanoToasts(container, translate = text => text) {
  const visible = new Map();

  /**
   * Display a local inference event without exposing its prompt or result.
   * @param {CustomEvent} event - The Nano request ID, operation, and stage.
   */
  function show({ detail }) {
    const message = detail?.action === "ocr" && detail.phase === "completed" && detail.addedGuideText
      ? "Tesseract finished reading the page. The viewer uses the detected text to route the arrow around labels."
      : messages[detail?.action]?.[["started", "completed", "failed", "empty"].indexOf(detail.phase)];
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
  return showNotice;

  /**
   * Wait for an open dialog to close before starting the toast's display time.
   * @param {string} message - The message key to translate.
   * @param {string} phase - The operation's stage.
   * @param {string} action - The operation that determines the icon.
   * @param {HTMLDialogElement} [dialog] - The dialog that would cover the toast.
   */
  function showNotice(message, phase = "completed", action = "download", dialog) {
    const reveal = () => display(Symbol(), message, phase, action);
    if (dialog?.open) dialog.addEventListener("close", reveal, { once: true });
    else reveal();
  }
}

/**
 * Show the inference source and keep its exchange open until explicitly dismissed.
 * @param {Record<string,HTMLElement>} ui - The dialog, transcript, and close controls.
 * @param {function(string):string} translate - The current interface translation function.
 */
export function mountNanoConversation(ui, translate) {
  const dialog = ui["nano-conversation"];
  const transcript = ui["nano-transcript"];
  const source = ui["inference-source"];
  const sourceLabel = ui["inference-source-label"];
  const responses = new Map();
  const visibleOperations = new Set();
  const dismissed = new WeakSet();

  /** @param {string} title - A heading for one side of the exchange. */
  function column(title) {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = translate(title);
    section.append(heading);
    return section;
  }

  /** @param {string} text - The literal prompt or response from the SDK. */
  function textBlock(text) {
    const pre = document.createElement("pre");
    pre.textContent = text;
    return pre;
  }

  /** @param {CustomEvent} event - The request, response, or failure from the model. */
  function showExchange({ detail }) {
    const { id, operation, phase, provider } = detail;
    const cloud = provider === "firebase";
    if (phase === "started") {
      source.hidden = false;
      source.dataset.provider = cloud ? "firebase" : "nano";
      sourceLabel.textContent = translate(cloud ? "Firebase AI Logic · Cloud" : "Gemini Nano · On device");
    }
    if (dismissed.has(operation)) return;
    if (phase !== "started") {
      const response = responses.get(id);
      if (!response) return;
      if (phase === "partial") {
        if (!response.dataset.streaming) {
          response.textContent = "";
          response.dataset.streaming = "true";
        }
        response.textContent += detail.response;
        return;
      }
      response.textContent = phase === "completed" ? detail.response || translate("The model returned no text.")
        : translate("The model could not complete this request.");
      responses.delete(id);
      return;
    }

    // Display literal request content and identify the provider for each exchange.
    ui["nano-conversation-title"].textContent = translate(cloud ? "Conversation with Firebase AI Logic" : "Conversation with Gemini Nano");
    ui["inference-location"].textContent = translate(cloud ? "Cloud · App Check verified" : "Running on this device");
    const exchange = document.createElement("article");
    exchange.className = "nano-exchange";
    const request = column(cloud ? "Form Bridge to Firebase" : "Form Bridge to Nano");
    const reply = column(cloud ? "Firebase to Form Bridge" : "Nano to Form Bridge");
    for (const part of detail.prompt) {
      if (typeof part.text === "string") request.append(textBlock(part.text));
      else if (part.inlineData?.mimeType === "image/png") {
        const image = document.createElement("img");
        image.src = "data:image/png;base64," + part.inlineData.data;
        image.alt = translate("PDF crop sent to the model");
        request.append(image);
      }
    }
    const response = textBlock(translate(cloud ? "Waiting for Firebase…" : "Waiting for Nano…"));
    response.setAttribute("role", "status");
    reply.append(response);
    exchange.append(request, reply);
    transcript.append(exchange);
    responses.set(id, response);
    visibleOperations.add(operation);
    if (!dialog.open) dialog.showModal();
    transcript.scrollTop = transcript.scrollHeight;
  }

  /** Clear the transcript and suppress any remaining batches from the dismissed operation. */
  function close() {
    for (const operation of visibleOperations) dismissed.add(operation);
    visibleOperations.clear();
    responses.clear();
    transcript.replaceChildren();
    dialog.close();
  }

  // Native dialogs expose a cancel event for Escape and platform back navigation.
  dialog.addEventListener("cancel", event => event.preventDefault());
  ui["nano-conversation-close"].addEventListener("click", close);
  ui["nano-conversation-close-icon"].addEventListener("click", close);
  globalThis.addEventListener(nanoConversationEvent, showExchange);
}
