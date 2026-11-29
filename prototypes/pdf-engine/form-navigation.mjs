import { createCopy } from "./localization.mjs";
import { createNanoIcon } from "../nano/nano-feedback.mjs";
import { createFormValidation } from "./form-validation.mjs";

/**
 * Keep the PDF's field name readable when its label includes instructions.
 * @param {string} label - The PDF field label or field name.
 * @returns {string} A short label for the assistance panel and field cards.
 */
export function shortFieldLabel(label) {
  // Name widgets can list a section and a shared heading before the specific name part.
  const namePart = label.match(/(?:^|\.\s+)(first name|middle initial|last name)(?=\s*(?:\.|$))/i)?.[1];
  if (namePart) return namePart[0].toUpperCase() + namePart.slice(1).toLowerCase();

  // Keep the actual field title after the printed section or item number.
  const withoutNumber = label.trim().replace(/^(?:section\s+[\divx]+\s*[:.–-]\s*|\d+[.)]\s+)/i, "");
  const withoutAside = withoutNumber.replace(/\s*\((?:the |enter |this |please )[^)]*\).*$/i, "");
  const [heading, instructions] = withoutAside.split(/(?<!\b[a-z])\.\s+/i, 2);

  // Use the input instructions to distinguish the parts of a split date field.
  const datePart = instructions?.match(/^enter \d+ digits? (month|day|year)\b/i)?.[1];
  if (datePart && heading) {
    const dateTitle = heading === heading.toUpperCase() ? heading[0] + heading.slice(1).toLowerCase() : heading;
    return dateTitle + " · " + datePart[0].toUpperCase() + datePart.slice(1).toLowerCase();
  }
  const title = heading.length > 72 ? heading.slice(0, 69).trimEnd() + "…" : heading;
  return title.replace(/\p{Lu}{4,}(?:['’]S\b)?/gu, word => word[0] + word.slice(1).toLowerCase());
}

/**
 * Bind the nearby cards and review dialog to the same field selection.
 * @param {Record<string, HTMLElement>} ui - The viewer controls indexed by ID.
 * @param {function(object):Promise<void>} select - Open a field and focus its editor.
 * @param {object} copy - Viewer locale and message functions.
 * @param {function():Promise<Map<object,string[]>>} readValidationSources - Printed evidence from the current PDF.
 * @param {function(AbortSignal):Promise<object[]>} readRulePages - Printed text across the current PDF.
 * @returns {object} Navigation display, with a shared review and download entry point.
 */
export function createFormNavigation(ui, select, copy = createCopy(), readValidationSources, readRulePages) {
  const { t } = copy;
  const cards = ui["field-cards"];
  const dialog = ui["review-dialog"];
  const validation = createFormValidation(ui, go, copy, readValidationSources, undefined, undefined, readRulePages, showRuleErrors);
  let entries = [];
  let current = -1;
  let busy = false;
  let ruleErrors = new Set();
  let invalidIds = new Set();

  /**
   * Move to the selected field and close the review if it was open.
   * @param {object|undefined} entry - The destination field.
   */
  function go(entry) {
    if (!entry || busy) return;
    if (dialog.open) closeReview();
    return select(entry);
  }

  /** Move to the next editable field in document order after applying an answer. */
  function goToNextEditable() {
    if (current < 0) return;
    return go(entries.find((entry, index) => index > current && entry.editable));
  }

  /**
   * Create a field button with status text that works without color.
   * @param {object} entry - Field location, title, and fill status.
   * @param {boolean} review - Include the saved value in the review dialog.
   * @returns {HTMLButtonElement} A navigation button.
   */
  function buttonFor(entry, review = false) {
    const button = document.createElement("button");
    const mark = document.createElement("span");
    const text = document.createElement("span");
    const title = document.createElement("strong");
    const note = document.createElement("small");

    // Keep the title prominent and identify the destination page.
    button.type = "button";
    button.className = review ? "review-entry" : "field-card";
    button.disabled = busy;
    button.title = entry.title;
    button.setAttribute("data-nano-active", String(entry.nano === true));
    if (!review && entries[current] === entry) button.setAttribute("aria-current", "step");
    const invalid = ruleErrors.has(entry.field);
    if (invalid) button.classList.add("field-error");
    mark.className = "field-mark " + entry.status.toLowerCase().replaceAll(" ", "-");
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = invalid ? "!" : { Empty: "○", Draft: "◷", Filled: "✓", "View only": "–" }[entry.status];
    title.textContent = entry.title;
    if (entry.nano) title.prepend(createNanoIcon());
    note.textContent = t("Page {0} · {1}", entry.page, t(invalid ? "Validation error" : entry.status));
    text.append(title, note);
    if (review && entry.preview) {
      // Show the verified Spanish reading next to the exact field value that will be exported.
      const bilingual = copy.language === "es" && entry.narrative;
      if (bilingual) {
        const reading = document.createElement("small");
        reading.className = "preview";
        reading.textContent = entry.spanish
          ? t("What the English answer says in Spanish") + "\n" + entry.spanish
          : t("Open the field to review this text in Spanish.");
        text.append(reading);
        const caption = document.createElement("small");
        caption.className = "preview-caption";
        caption.textContent = t("English text for the PDF");
        text.append(caption);
      }
      const preview = document.createElement("small");
      preview.className = "preview";
      preview.textContent = entry.preview;
      if (bilingual) preview.lang = "en";
      text.append(preview);
    }
    button.append(mark, text);
    button.addEventListener("click", () => go(entry));
    return button;
  }

  /** Show fields that have a value in the file or a draft awaiting review. */
  function renderReview() {
    const drafts = entries.filter(entry => entry.status === "Draft");
    const filled = entries.filter(entry => entry.status === "Filled");
    ui["review-summary"].textContent = drafts.length
      ? t(drafts.length === 1 ? "1 draft to apply. The download includes applied answers."
        : "{0} drafts to apply. The download includes applied answers.", drafts.length)
      : filled.length ? t(filled.length === 1 ? "1 filled field in this copy." : "{0} filled fields in this copy.", filled.length)
        : t("Apply an answer to see it here.");

    // Include empty fields when a cached rule says they must be filled.
    const missing = entries.filter(entry => entry.status === "Empty" && ruleErrors.has(entry.field));
    ui["review-items"].replaceChildren(...[...drafts, ...filled, ...missing].map(entry => {
      const item = document.createElement("li");
      item.append(buttonFor(entry, true));
      return item;
    }));
  }

  /**
   * Open the same review from the toolbar and export actions.
   * @returns {boolean} Whether the document has editable fields to review.
   */
  function openReview() {
    if (ui["review-form"].disabled) return false;
    if (dialog.open) return true;
    renderReview();
    void validation.open(entries);
    dialog.showModal();
    return true;
  }

  /** Close the review and cancel work on its snapshot. */
  function closeReview() {
    validation.close();
    dialog.close();
  }

  /**
   * Bind a single click and a repeating mouse or touch press to the same field arrow.
   * @param {HTMLButtonElement} button - The arrow that owns the pointer gesture.
   * @param {number} direction - The index change for each step.
   * @returns {function():boolean} Whether the button must retain capture during rendering.
   */
  function bindFieldStep(button, direction) {
    let press;
    let repeated = false;

    /** @param {object} held - The current press, which can end while navigation is rendering. */
    async function repeat(held) {
      const destination = entries[current + direction];
      if (press !== held || dialog.open || !destination) return;
      repeated = true;
      await go(destination);
      if (press === held) held.timer = setTimeout(() => repeat(held), 120);
    }

    button.addEventListener("pointerdown", event => {
      if (button.disabled || press || !event.isPrimary || event.button !== 0) return;
      repeated = false;
      const held = { id: event.pointerId };
      press = held;
      button.setPointerCapture(held.id);
      held.timer = setTimeout(() => repeat(held), 330);
    });

    /** @param {PointerEvent} event - Release, cancellation, or loss of pointer capture. */
    function stop(event) {
      if (press?.id !== event.pointerId) return;
      clearTimeout(press.timer);
      press = undefined;
    }
    // Capture the release even when the pointer ends outside the navigation tray.
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, stop);
    button.addEventListener("contextmenu", event => {
      if (press) event.preventDefault();
    });
    button.addEventListener("click", event => {
      if (repeated && (event.detail || event.pointerType)) {
        repeated = false;
        return;
      }
      go(entries[current + direction]);
    });
    return () => Boolean(press);
  }

  const holdingPrevious = bindFieldStep(ui["previous-field"], -1);
  const holdingNext = bindFieldStep(ui["next-field"], 1);
  ui["review-form"].addEventListener("click", openReview);
  ui["close-review"].addEventListener("click", closeReview);
  dialog.addEventListener("close", () => {
    if (!dialog.open) validation.close();
  });

  /**
   * Mark a visible widget without changing its focus or ordinary label.
   * @param {HTMLButtonElement} button - The widget overlay identified by its PDF field ID.
   */
  function markRuleError(button) {
    const invalid = invalidIds.has(button.dataset.field);
    button.classList.toggle("field-error", invalid);
    if (invalid) button.setAttribute("aria-description", t("Validation error"));
    else button.removeAttribute("aria-description");
  }

  /**
   * Refresh error indicators after applying an answer or extracting rules.
   * @param {Set<object>} invalid - Widgets that violate a checked rule.
   */
  function showRuleErrors(invalid) {
    ruleErrors = invalid;
    invalidIds = new Set([...invalid].map(field => field.id));
    for (const button of ui.hotspots.children) markRuleError(button);
    const selected = entries[current];
    const onPage = selected ? entries.filter(entry => entry.page === selected.page) : [];
    const first = Math.max(0, Math.min(onPage.indexOf(selected) - 1, onPage.length - 3));
    cards.replaceChildren(...onPage.slice(first, first + 3).map(entry => buttonFor(entry)));
    if (dialog.open) renderReview();
  }

  /**
   * Refresh the view from actual PDF field values and local drafts.
   * @param {object[]} nextEntries - Navigable fields across the document.
   * @param {object|undefined} field - Currently selected widget.
   * @param {boolean} locked - Whether rendering or export is busy.
   * @param {boolean} canDownload - Whether document permissions allow export.
   * @param {object|undefined} document - The opened PDF instance.
   */
  function render(nextEntries, field, locked, canDownload, document) {
    entries = nextEntries;
    current = entries.findIndex(entry => entry.field === field);
    busy = locked;
    const invalid = validation.updateDocument(document, entries);
    validation.allowDownload(canDownload && !busy);
    const editable = entries.filter(entry => entry.editable);
    const selected = entries[current];
    ui["field-tray"].hidden = !selected;
    ui["review-form"].disabled = busy || !editable.length;
    ui["previous-field"].disabled = (!holdingPrevious() && busy) || current <= 0;
    ui["next-field"].disabled = (!holdingNext() && busy) || current < 0 || current + 1 >= entries.length;

    // Count applied values in editable fields and show nearby cards on the selected page.
    const filled = editable.filter(entry => entry.filled).length;
    ui["field-progress"].max = Math.max(1, editable.length);
    ui["field-progress"].value = filled;
    ui["field-progress"].setAttribute("aria-valuetext", t("{0} of {1} filled", filled, editable.length));
    showRuleErrors(invalid);
  }

  return { render, openReview, closeReview, goToNextEditable, markRuleError };
}

