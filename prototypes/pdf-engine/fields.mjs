// Keep field detection, positioning, and writing independent of the interface.

/**
 * Return interactive widgets with real page coordinates.
 * @param {object} page - A PDF.js page proxy.
 * @returns {Promise<object[]>} Detected widgets.
 */
export async function readFields(page) {
  const annotations = await page.getAnnotations({ intent: "display" });

  // Ignore invisible, empty, or malformed rectangles.
  return annotations.filter(field =>
    field.subtype === "Widget" && !field.hidden && !field.noView &&
    field.rect?.length === 4 && field.rect.every(Number.isFinite) &&
    field.rect[0] !== field.rect[2] && field.rect[1] !== field.rect[3]
  );
}

/**
 * Convert a PDF rectangle into a box in the rendered page.
 * @param {object} viewport - The viewport used to render the page.
 * @param {number[]} rect - PDF coordinates of the widget.
 * @returns {{left:number, top:number, width:number, height:number}} Display box.
 */
export function fieldBox(viewport, rect) {
  const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
  const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
  return {
    left: Math.min(x1, x2),
    top: Math.min(y1, y2),
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

/**
 * Get the editor type for a detected widget.
 * @param {object} field - A PDF.js widget.
 * @returns {string} The supported editor type or "unsupported".
 */
export function editorType(field) {
  if (field.readOnly) return "unsupported";
  if (field.fieldType === "Tx") return "text";
  if (field.checkBox) return "checkbox";
  return "unsupported";
}

/**
 * Check whether an editable widget can receive translated paragraph text.
 * @param {object|undefined} field - A visible widget returned by readFields.
 * @returns {boolean} Whether to offer translation.
 */
export function supportsTranslation(field) {
  return Boolean(field?.multiLine && editorType(field) === "text" && !field.password && !field.comb);
}

/**
 * Order PDF widgets by rows in the rendered page, including rotated pages.
 * @param {object[]} fields - Widgets on the current page.
 * @param {object} viewport - PDF.js viewport at scale one.
 * @returns {object[]} The original widgets in visual reading order.
 */
export function sortFieldsVisually(fields, viewport) {
  const positioned = fields.map(field => ({ field, ...fieldBox(viewport, field.rect) }));
  const rows = [];
  // Anchor each row to its first widget so small vertical offsets cannot merge consecutive rows.
  for (const item of positioned.sort((a, b) => a.top - b.top || a.left - b.left)) {
    const row = rows.at(-1);
    const anchor = row?.[0];
    if (anchor && item.top - anchor.top <= Math.min(6, anchor.height / 3, item.height / 3)) row.push(item);
    else rows.push([item]);
  }
  return rows.flatMap(row => row.toSorted((a, b) => a.left - b.left).map(item => item.field));
}

/**
 * Return the current value, including edits applied in this session.
 * @param {object} pdf - The open PDF.js document.
 * @param {object} field - A PDF.js widget.
 * @returns {string|boolean} The editable value.
 */
export function fieldValue(pdf, field) {
  const initial = field.checkBox ? field.fieldValue === field.exportValue : field.fieldValue ?? "";
  return pdf.annotationStorage.getValue(field.id, { value: initial }).value;
}

/**
 * Choose a measuring font for a PDF text field with a fixed font size.
 * @param {object} field - The field with PDF font appearance metadata.
 * @returns {string|undefined} A CSS font shorthand, when the PDF sets a size.
 */
export function fieldMeasurementFont(field) {
  const { fontName = "", fontSize } = field.defaultAppearanceData ?? {};
  if (!(fontSize > 0)) return undefined;

  // Match common PDF fonts to browser families with similar character widths.
  const family = /courier|mono|^co(?:bo|boob|ob)$/i.test(fontName) ? '"Courier New", "Liberation Mono", monospace'
    : /times|^serif$|^ti(?:ro|it|bo|bi)$/i.test(fontName) ? '"Times New Roman", "Liberation Serif", serif'
    : 'Arial, "Liberation Sans", sans-serif';
  const style = /italic|oblique|^ti(?:it|bi)$|^he(?:ob|boob)$|^co(?:ob|boob)$/i.test(fontName) ? "italic " : "";
  const weight = /bold|^(?:tibo|tibi|hebo|heboob|cobo|coboob)$/i.test(fontName) ? "bold " : "";
  return style + weight + fontSize + "px " + family;
}

/**
 * Estimate whether a fixed-size multiline box can display the full draft.
 * @param {object} field - The text widget, with size in PDF points.
 * @param {string} value - The editable English draft.
 * @param {function(string):number} measure - Measure text width at the PDF font size.
 * @returns {boolean} Whether all wrapped lines fit inside the box.
 */
export function multilineTextFits(field, value, measure) {
  const fontSize = field.defaultAppearanceData?.fontSize;
  if (!value || !(fontSize > 0)) return true;
  const [left, bottom, right, top] = field.rect;
  const rotated = Math.abs(field.rotation ?? 0) % 180 === 90;
  const width = Math.abs(rotated ? top - bottom : right - left) - 6;
  const height = Math.abs(rotated ? right - left : top - bottom) - 4;
  const maxLines = Math.floor(height / (fontSize * 1.35));
  let lines = 0;

  // Count explicit line breaks and word wrapping with space for the PDF field padding.
  for (const paragraph of value.split("\n")) {
    let row = "";
    lines++;
    for (const word of paragraph.match(/\s*\S+/gu) ?? []) {
      if (measure(row + word) <= width) {
        row += word;
      } else {
        row = word.trimStart();
        if (measure(row) > width) return false;
        lines++;
      }
    }
    if (lines > maxLines) return false;
  }
  return true;
}

/**
 * Stage a validated edit for rendering and PDF export.
 * @param {object} pdf - The open PDF.js document.
 * @param {object} field - A PDF.js widget.
 * @param {string|boolean} value - The new field value.
 * @param {object[]} widgets - Widgets in the document, including repeated fields.
 */
export function applyValue(pdf, field, value, widgets = []) {
  // Check the editor's input before placing it in the document's annotation storage.
  const type = editorType(field);
  if (type === "unsupported") throw new Error("This field cannot be edited.");
  if (type === "checkbox" && typeof value !== "boolean") throw new Error("Select a checkbox state.");
  if (type === "text" && (typeof value !== "string" || (field.maxLen && value.length > field.maxLen))) {
    throw new Error("The answer exceeds the field's character limit.");
  }

  // Mirror PDF.js form behavior for widgets that share a logical field name.
  if (field.fieldName) {
    const related = widgets.filter(widget => widget.id !== field.id &&
      widget.fieldName === field.fieldName && editorType(widget) === type);
    for (const widget of related) {
      const siblingValue = type === "checkbox" ? value && widget.exportValue === field.exportValue : value;
      pdf.annotationStorage.setValue(widget.id, { value: siblingValue });
    }
  }
  pdf.annotationStorage.setValue(field.id, { value });
}
