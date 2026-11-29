const titleWords = /\b(?:application|request|statement|declaration|tax return|solicitud|declaraci[oó]n|formulario)\b/iu;
const sectionStart = /^(?:part|parte|section|secci[oó]n)\s+(?:[ivxl]+|\d+|[a-z])(?=\s|[.):-]|$)/iu;
const instructionsStart = /^(?:instructions|instrucciones)\s*:/iu;
const w9sTitle = /^Request for Student[’']s or Borrower[’']s Taxpayer Identification Number and Certification$/iu;

/**
 * Give the form-wide purpose directly when its printed title identifies the W-9S.
 * @param {string|undefined} title - The document title found on its first page.
 * @param {"en"|"es"} language - Language for the explanation.
 * @returns {string|undefined} Bilingual form guidance independent of the selected field.
 */
export function verifiedFormSummary(title, language) {
  if (!title || !w9sTitle.test(title)) return undefined;
  return language === "es"
    ? "Este formulario sirve para solicitar y certificar el número de identificación fiscal del estudiante o prestatario."
    : "This form requests and certifies the student’s or borrower’s taxpayer identification number.";
}

/**
 * Recover a few public headings and explicit instructions from positioned PDF text.
 * @param {object[]} spans - Printed text outside widget rectangles, at scale 1.
 * @param {number} pageHeight - Height of the visible PDF page.
 * @returns {object} A possible title, top-of-page instructions, and positioned sections.
 */
export function readFormContext(spans, pageHeight) {
  const text = spans.map(span => ({ ...span, text: span.text.replace(/\s+/gu, " ").trim() }))
    .filter(span => /\p{L}{2}/u.test(span.text))
    .sort((a, b) => a.top - b.top || a.left - b.left);
  const header = text.filter(span => span.top < pageHeight * .19);
  const lead = header.find(span => span.height >= 11 && span.text.length >= 14 &&
    span.text.length <= 140 && titleWords.test(span.text) && !sectionStart.test(span.text));

  // Join a second title line only when it uses the same size and center.
  const continuation = lead && header.find(span => {
    const gap = span.top - lead.top - lead.height;
    const shift = span.left + span.width / 2 - lead.left - lead.width / 2;
    return gap >= -3 && gap <= 6 && Math.abs(shift) <= 15 && Math.abs(span.height - lead.height) < 1.5;
  });
  const title = lead && [lead.text, continuation?.text].filter(Boolean).join(" ").slice(0, 180);

  // An explicit instructions block near the header can provide the form's purpose.
  const start = title && header.find(span => instructionsStart.test(span.text));
  const instructionText = start && text.filter(span => span.top >= start.top - 1 && span.top <= start.top + 23 &&
    span.left >= start.left - 4 && !sectionStart.test(span.text))
    .sort((a, b) => Math.round(a.top / 3) - Math.round(b.top / 3) || a.left - b.left)
    .map(span => span.text).join(" ");
  const instructions = instructionText?.length > 320 ? instructionText.slice(0, 320).replace(/\s+\S*$/u, "") + "…" : instructionText;

  // Some PDFs store the part number and the heading as separate spans on one line.
  const sections = text.filter(span => sectionStart.test(span.text)).map(span => {
    const right = span.left + span.width;
    const suffix = /^\S+\s+\S+[:.)-]?$/u.test(span.text) && text.find(next =>
      Math.abs(next.top - span.top) <= 2 && next.left >= right && next.left - right <= 42);
    return { top: span.top, text: [span.text, suffix?.text].filter(Boolean).join(" ").slice(0, 160) };
  });
  return { title, instructions, sections };
}
