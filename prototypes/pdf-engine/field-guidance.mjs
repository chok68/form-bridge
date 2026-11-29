// Use the VA form's printed prompts to explain each widget in plain Spanish.
const vaFields = {
  Veterans_Beneficiary_First_Name: ["Nombre de pila", "Escribe el nombre de pila del veterano o de la persona beneficiaria tal como aparece en sus documentos."],
  Middle_Initial1: ["Inicial del segundo nombre", "Si tiene segundo nombre, escribe solo su primera letra."],
  Last_Name: ["Apellido", "Escribe el apellido del veterano o de la persona beneficiaria tal como aparece en sus documentos."],
  VETERANSSOCIALSECURITYNUMBERFirstThreeNumbers: ["Seguro Social · Primeros 3 dígitos", "Escribe los primeros 3 dígitos del número de Seguro Social del veterano."],
  VETERANSSOCIALSECURITYNUMBERSecondTwoNumbers: ["Seguro Social · Siguientes 2 dígitos", "Escribe los 2 dígitos del medio del número de Seguro Social del veterano."],
  VETERANSSOCIALSECURITYNUMBERLastFourNumbers: ["Seguro Social · Últimos 4 dígitos", "Escribe los últimos 4 dígitos del número de Seguro Social del veterano."],
  VA_File_Number_If_Applicable: ["Número de expediente del VA", "Si corresponde, escribe el número de expediente de 9 dígitos asignado por el VA."],
  Veterans_Service_Number_If_Applicable: ["Número de servicio militar", "Si corresponde, escribe el número de servicio militar del veterano."],
  AreaCode: ["Teléfono · Código de área", "Escribe los 3 dígitos del código de área del teléfono."],
  FirstThreeNumbers: ["Teléfono · Siguientes 3 dígitos", "Escribe los 3 dígitos que siguen al código de área."],
  LastFourNumbers: ["Teléfono · Últimos 4 dígitos", "Escribe los últimos 4 dígitos del teléfono."],
  International_Phone_Number: ["Teléfono internacional", "Si corresponde, escribe el número internacional, incluido el código de país."],
  CurrentMailingAddress_NumberAndStreet: ["Dirección postal · Número y calle", "Escribe el número y el nombre oficial de la calle, la ruta rural o el apartado postal."],
  CurrentMailingAddress_ApartmentOrUnitNumber: ["Apartamento o unidad", "Si corresponde, escribe el número de apartamento o unidad de la dirección postal."],
  CurrentMailingAddress_City: ["Ciudad", "Escribe el nombre oficial de la ciudad de la dirección postal."],
  CurrentMailingAddress_StateOrProvince: ["Estado o provincia", "Escribe la abreviatura del estado o de la provincia de la dirección postal."],
  CurrentMailingAddress_Country: ["País", "Escribe el código de 2 caracteres del país de la dirección postal."],
  CurrentMailingAddress_ZIPOrPostalCode_FirstFiveNumbers: ["Código postal · Primera parte", "Escribe el código postal. En EE. UU., introduce aquí los primeros 5 dígitos."],
  CurrentMailingAddress_ZIPOrPostalCode_LastFourNumbers: ["Código postal · Últimos 4 dígitos", "Si el código ZIP de EE. UU. incluye 4 dígitos adicionales, escríbelos aquí."],
  Digital_Signature: ["Firma", "Este espacio del PDF está reservado para la firma digital del veterano o de la persona beneficiaria."],
};

const dateParts = {
  Month: ["Mes", "2 dígitos, por ejemplo 05 para mayo"],
  Day: ["Día", "2 dígitos, por ejemplo 09"],
  Year: ["Año", "4 dígitos, por ejemplo 2025"],
};

/**
 * Read the last component of a PDF form field's name.
 * @param {object} field - The widget with a PDF.js field name.
 * @returns {string} The component without its occurrence index.
 */
function fieldKey(field) {
  return (field.fieldName ?? "").split(".").at(-1).replace(/\[\d+\]$/, "");
}

/**
 * Find a readable metadata label without looking at the field value or other page content.
 * @param {object} field - The selected PDF widget.
 * @returns {string|undefined} A usable label for on-device guidance.
 */
export function readableFieldLabel(field) {
  const key = fieldKey(field).trim().replace(/[_-]+/g, " ");
  const name = /\s/u.test(key) ? key : key.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2");
  const opaque = /^(?:(?:fill\s*)?(?:texto?|check\s*box|field|campo|button|widget|input|dropdown|signature\s*field|unnamed)\s*\d*|[a-z]*\d+(?:\s+\d+)*)[.!]?$/i;
  for (const candidate of [field.alternativeText, name]) {
    if (typeof candidate !== "string") continue;
    const label = candidate.replace(/\s+/gu, " ").trim();
    if (/\p{L}{2}/u.test(label) && !label.startsWith("#") && !opaque.test(label)) return label.slice(0, 600);
  }
}

const spanishFieldWords = /\b(?:apellidos?|nombres?|fecha|nacimiento|lugar|país|nacionalidad(?:es)?|sexo|estado civil|domicilio|dirección|teléfono|número|firma|profesión|válido hasta|otros?\s*\(especif[ií]quese\))(?=\W|$)/iu;
const englishFieldWords = /\b(?:surnames?|family names?|first names?|given names?|birth|date|place|country|nationalit(?:y|ies)|sex|marital status|address|telephone|number|signature|occupation|valid until|other\s*\((?:please\s+)?specify\))(?=\W|$)/iu;
const spanishOther = /^\s*otr[oa]s?\s*\(\s*especif[ií]quese\s*\)\s*[/:]?\s*$/iu;
const englishOther = /^\s*\/?\s*other\s*\(\s*(?:please\s+)?specify\s*\)\s*:?\s*$/iu;
const otherDetails = /\b(?:otr[oa]s?\s*\(\s*especif[ií]quese\s*\)|other\s*\(\s*(?:please\s+)?specify\s*\))/iu;
const subsistenceHeading = /\b(?:medios de subsistencia|means of subsistence)\b/iu;
const specifyDetails = /^\(\s*especif[ií]quese\s*\/\s*please specify\s*\)\s*:?$/iu;
const maritalStatusHeading = /^(?:\d+[.)]\s*)?estado civil\s*\/\s*marital status\s*:?$/iu;
const guardianHeading = /^persona que ejerce la patria potestad\b.*\btutor legal\b/iu;
const familyHeading = /^datos personales del miembro de la familia\b.*\bpersonal data of the family member\b/iu;
const numberedCaption = /^\d{1,3}[.)]/u;

// Common standalone captions are field labels even when the PDF omits a colon.
const standaloneTitles = new Map([
  ["name of student or borrower (see instructions)", ["Name of student or borrower", "Nombre del estudiante o prestatario"]],
  ["taxpayer identification number", ["Taxpayer identification number", "Número de identificación del contribuyente"]],
  ["address (number and street)", ["Address (number and street)", "Dirección (número y calle)"]],
  ["apt. or suite no.", ["Apartment or suite number", "Número de apartamento u oficina"]],
  ["city", ["City", "Ciudad", "Enter the city name.", "Escribe el nombre de la ciudad."]],
  ["state", ["State", "Estado", "Enter the state for this address.", "Indica el estado que corresponde a esta dirección."]],
  ["zip code", ["ZIP code", "Código postal", "Enter the ZIP code for this address.", "Escribe el código postal de esta dirección."]],
  ["tuition account number", ["Tuition account number", "Número de cuenta de matrícula"]],
  ["loan account number", ["Loan account number", "Número de cuenta del préstamo"]],
]);

/**
 * Turn a PDF label into a short display title, keeping a clear bilingual part when present.
 * @param {string} label - The metadata label or an adjacent printed caption.
 * @param {"en"|"es"} language - The viewer language.
 * @returns {string} Readable title derived without inference.
 */
export function pdfFieldTitle(label, language) {
  const cleaned = label.replace(/^\d+(?:[.)]\s*|\s+)/u, "").replace(/[:.]$/u, "").trim();
  if (guardianHeading.test(cleaned)) {
    return language === "es" ? "Patria potestad o tutela legal" : "Parental authority or legal guardian";
  }
  if (familyHeading.test(cleaned)) {
    return language === "es" ? "Datos del familiar (si procede)" : "Family member’s details (if applicable)";
  }
  const parts = cleaned.split(/\s*[\/|]\s*|(?<=\p{Ll})(?=\p{Lu})/u, 2);
  const [first, second] = parts;
  // Split only recognizable bilingual pairs. A slash can also join parts of one label.
  const bilingual = parts.length === 2 && spanishFieldWords.test(first) && englishFieldWords.test(second);
  const title = bilingual ? language === "es" ? first : second : cleaned;
  return title.length > 80 ? title.slice(0, 77).trimEnd() + "…" : title;
}

/**
 * Read the preceding caption row, keeping same-line text fragments together.
 * @param {object} next - The first span on the following row.
 * @param {object} box - The matched widget's rectangle.
 * @param {object[]} spans - Visible text spans that do not overlap any widget.
 * @returns {{lead:object,text:string}|undefined} One aligned row when its start is clear.
 */
function previousCaptionRow(next, box, spans) {
  const preceding = spans.filter(span => {
    const gap = next.top - span.top - span.height;
    return gap >= -1 && gap <= Math.max(5, next.height) &&
      span.left >= box.left - 5 && span.left + span.width <= box.left + box.width + 4;
  });
  const leads = preceding.filter(span => Math.abs(span.left - box.left) <= 5);
  if (leads.length !== 1) return undefined;
  const lead = leads[0];
  const row = preceding.filter(span => Math.abs(span.top - lead.top) <= 2).sort((a, b) => a.left - b.left);
  let text = lead.text.trim();
  let right = lead.left + lead.width;

  // A PDF may put the printed number or the English translation in a separate span.
  for (const span of row.slice(row.indexOf(lead) + 1)) {
    if (span.left - right > 6) break;
    text += " " + span.text.trim();
    right = span.left + span.width;
  }
  return { lead, text };
}

/**
 * Join a wrapped caption to its numbered heading or an unambiguous bilingual lead.
 * @param {object} last - The last line immediately above the field.
 * @param {object} box - The matched widget's rectangle.
 * @param {object[]} spans - Visible text spans outside the editable widgets.
 * @returns {string} The caption reconstructed from contiguous lines, when identifiable.
 */
function wrappedCaption(last, box, spans) {
  const tail = last.text.trim();
  if (numberedCaption.test(tail)) return tail;
  const [spanishTail, englishTail] = tail.split("/", 2);
  const continuesSpanish = englishTail && englishFieldWords.test(englishTail) && !spanishFieldWords.test(spanishTail);
  let next = last;
  let caption = tail;

  // A long caption can cover several lines, but it must lead to a numbered prompt.
  for (let index = 0; index < 3; index++) {
    const row = previousCaptionRow(next, box, spans);
    if (!row || row.text.endsWith(":") || row.text.length + caption.length >= 600) break;
    caption = row.text + " " + caption;
    if (numberedCaption.test(row.text) && /\p{L}{2}/u.test(row.text)) return caption;
    if (index === 0 && continuesSpanish && !row.text.includes("/") && spanishFieldWords.test(row.text) &&
      /\b(?:de|del|el|la|en|por|a)\s*$/iu.test(row.text)) return caption;
    next = row.lead;
  }
  return tail;
}

/**
 * Join a bilingual "Other" label when PDF.js split it into adjacent spans.
 * @param {object[]} spans - Visible text that lies outside the editable widgets.
 * @returns {object[]} Text spans with unmistakable bilingual pairs joined.
 */
function joinOtherLabels(spans) {
  const used = new Set();
  const joined = [];
  for (const english of spans.filter(span => englishOther.test(span.text))) {
    const preceding = spans.filter(span => {
      const gap = english.left - span.left - span.width;
      return !used.has(span) && Math.abs(english.top - span.top) <= 2 && gap >= -1 && gap <= 8 && spanishOther.test(span.text);
    });
    if (preceding.length !== 1) continue;
    const [spanish] = preceding;
    used.add(spanish);
    used.add(english);
    joined.push({
      ...english,
      left: spanish.left,
      width: english.left + english.width - spanish.left,
      text: spanish.text.trim().replace(/[/:]$/u, "") + "/" + english.text.trim().replace(/^\/\s*/u, ""),
    });
  }
  return spans.filter(span => !used.has(span)).concat(joined);
}

/**
 * Trim a leading checkbox symbol that PDF.js included in the caption span.
 * @param {object} span - The text and its rectangle.
 * @param {object[]} buttons - The page's checkbox and radio widget rectangles.
 * @returns {object} The caption with the symbol removed and its text bounds adjusted.
 */
function trimCheckboxSymbol(span, buttons) {
  const text = span.text.replace(/^\s*[□☐☑☒]\s*/u, "");
  if (text === span.text) return span;
  const adjacent = buttons.filter(box =>
    Math.abs(box.left - span.left) <= 3 &&
    box.top < span.top + span.height && box.top + box.height > span.top
  );
  const left = Math.max(span.left, ...adjacent.map(box => box.left + box.width));
  return { ...span, text, left, width: Math.max(0, span.left + span.width - left) };
}

/**
 * Recognize multiple widgets for the same field at the same visible location.
 * @param {object} first - The first widget and its PDF bounds.
 * @param {object} second - Another widget that matches the printed caption.
 * @param {Map<string,object>} boxes - Widget rectangles in PDF page points.
 * @returns {boolean} Whether both widgets represent one visible field.
 */
function sameFieldPosition(first, second, boxes) {
  if (first === second) return true;
  if (!first.fieldName || first.fieldName !== second.fieldName || first.fieldType !== second.fieldType) return false;
  const a = boxes.get(first.id);
  const b = boxes.get(second.id);
  return ["left", "top", "width", "height"].every(key => Math.abs(a[key] - b[key]) <= 1);
}

/**
 * Recover a printed signature caption from the lines immediately above a signature widget.
 * @param {object} box - The PDF signature widget's rectangle.
 * @param {object[]} spans - Visible text spans outside the widgets.
 * @returns {string|undefined} The caption when there is one continuous signature heading.
 */
function signatureCaption(box, spans) {
  const above = spans.filter(span =>
    Math.abs(span.left - box.left) <= 5 && span.left + span.width <= box.left + box.width + 4 &&
    span.top >= box.top - 48 && span.top + span.height <= box.top + 1
  ).sort((a, b) => a.top - b.top);
  const leads = above.filter(span => /^(?:firma|signature)\b/iu.test(span.text.trim()));
  if (leads.length !== 1) return undefined;
  const lines = above.slice(above.indexOf(leads[0]));

  // Keep the caption only when its lines form one block against the signature box.
  const last = lines.at(-1);
  const gap = box.top - last.top - last.height;
  if (gap > 10 || lines.some((line, index) => index && line.top - lines[index - 1].top > 17)) return undefined;
  return lines.map(line => line.text.trim()).join(" ");
}

/**
 * Identify an inline "please specify" field attached to the Other marital-status checkbox.
 * @param {object} span - The printed qualifier immediately left of the text field.
 * @param {object} box - The text-field rectangle.
 * @param {object[]} spans - Visible text spans outside the widgets.
 * @param {object[]} fields - Widgets on the current page.
 * @param {Map<string,object>} boxes - Widget rectangles in PDF page points.
 * @returns {boolean} Whether both the section and its Other checkbox match.
 */
function isOtherMaritalStatus(span, box, spans, fields, boxes) {
  const section = spans.some(heading => heading.top < span.top && span.top - heading.top <= 72 &&
    Math.abs(heading.left - span.left) <= 18 && maritalStatusHeading.test(heading.text.trim()));
  if (!section) return false;
  return fields.some(field => {
    if (!field.checkBox || !/^(?:otros?(?:\s*\/?\s*other)?|other)$/iu.test(readableFieldLabel(field) ?? "")) return false;
    const option = boxes.get(field.id);
    const gap = option && box.top - option.top - option.height;
    return option && gap >= -1 && gap <= 12 &&
      option.left >= box.left && option.left + option.width <= box.left + box.width;
  });
}

/**
 * Keep only printed text outside the widgets, allowing for small font-bound overlaps.
 * @param {object[]} fields - All widgets on the current page.
 * @param {Map<string,object>} boxes - Widget rectangles measured in PDF page points.
 * @param {object[]} spans - PDF.js text spans with their positions in the same coordinates.
 * @returns {object[]} Visible spans that lie outside the editable content.
 */
export function outsidePrintedSpans(fields, boxes, spans) {
  const rectangles = [...boxes.values()];
  const buttons = fields.filter(field => field.checkBox || field.radioButton).map(field => boxes.get(field.id)).filter(Boolean);
  const textSpans = spans.map(span => trimCheckboxSymbol(span, buttons));
  return joinOtherLabels(textSpans.filter(({ left, top, width, height }) => !rectangles.some(box =>
    Math.min(left + width, box.left + box.width) - Math.max(left, box.left) > 1 &&
    Math.min(top + height, box.top + box.height) - Math.max(top, box.top) > 2
  )));
}

/**
 * Collect nearby printed fragments and their bounds in each widget's own area.
 * @param {object[]} fields - All widgets on the current page.
 * @param {Map<string,object>} boxes - Widget rectangles measured in PDF page points.
 * @param {object[]} spans - Positioned PDF.js text.
 * @returns {Map<object,object[]>} Positioned fragments keyed by their nearby widget.
 */
export function findPrintedCandidates(fields, boxes, spans) {
  const text = outsidePrintedSpans(fields, boxes, spans).filter(span => /\p{L}{2}/u.test(span.text));
  const evidence = new Map();
  for (const field of fields) {
    const box = boxes.get(field.id);
    if (!box || (field.fieldType !== "Tx" && !field.checkBox)) continue;
    const candidates = [];
    for (const span of text) {
      // Use the same column above text boxes, or the same row for an inline label.
      const right = span.left + span.width;
      const verticalGap = box.top - span.top - span.height;
      const above = !field.checkBox && verticalGap >= -2 && verticalGap <= 22 &&
        span.left >= box.left - 6 && right <= box.left + box.width + 6;
      const gap = field.checkBox ? span.left - box.left - box.width : box.left - right;
      const centerDistance = Math.abs(span.top + span.height / 2 - box.top - box.height / 2);
      const inline = gap >= -2 && gap <= 25 && centerDistance <= box.height / 2 + 2;
      if (!above && !inline) continue;
      candidates.push({ span: { ...span, text: span.text.trim().slice(0, 160) },
        distance: above ? Math.abs(verticalGap) : Math.abs(gap) });
    }
    // Keep prompt size bounded even on densely printed pages.
    const closest = candidates.sort((a, b) => a.distance - b.distance).map(candidate => candidate.span);
    if (closest.length) evidence.set(field, closest.filter((span, index) =>
      closest.findIndex(other => other.text === span.text) === index).slice(0, 3));
  }
  return evidence;
}

/**
 * Use the same nearby fragments as plain text in field explanations.
 * @param {object[]} fields - Page widgets.
 * @param {Map<string,object>} boxes - Widget rectangles in page points.
 * @param {object[]} spans - Positioned form text.
 * @returns {Map<object,string[]>} Nearby text for each matched widget.
 */
export function findPrintedEvidence(fields, boxes, spans) {
  return new Map([...findPrintedCandidates(fields, boxes, spans)].map(([field, fragments]) =>
    [field, fragments.map(fragment => fragment.text)]));
}

/**
 * Find printed captions above or immediately left of widgets with missing or incomplete metadata.
 * @param {object[]} fields - The widgets on the current page.
 * @param {Map<string,object>} boxes - Widget rectangles measured in PDF page points.
 * @param {object[]} spans - PDF.js text spans with their positions in the same coordinates.
 * @returns {Map<object,{text:string,help?:string,example?:string}>} Unambiguous captions and matching field guidance.
 */
export function findPrintedLabels(fields, boxes, spans) {
  const labels = new Map();
  const outside = outsidePrintedSpans(fields, boxes, spans);
  const perField = new Map();
  for (const span of outside) {
    const { text, left, top, width, height } = span;
    const caption = text.trim();
    const specify = otherDetails.test(caption);
    const qualifier = specifyDetails.test(caption);
    const standalone = standaloneTitles.get(caption.toLowerCase());
    if ((!standalone && !specify && !qualifier && !caption.endsWith(":")) || caption.length > 150 || !/\p{L}{2}/u.test(caption)) continue;
    const bottom = top + height;
    const right = left + width;

    // The line above aligns with the field's start. An inline label ends at the field.
    const matches = fields.filter(field => {
      const box = boxes.get(field.id);
      if (!box || field.fieldType !== "Tx") return false;
      const above = !qualifier && Math.abs(left - box.left) <= (specify ? 22 : 5) && box.top - bottom >= -2 &&
        box.top - bottom <= (standalone ? 4 : 15) && right <= box.left + box.width + 4;
      if (standalone) return above;
      const inline = box.left - right >= -1 && box.left - right <= 14 &&
        top + height / 2 >= box.top - 2 && top + height / 2 <= box.top + box.height + 2;
      return above || inline;
    });
    const [field] = matches;
    if (!field || !matches.every(widget => sameFieldPosition(field, widget, boxes))) continue;
    const box = boxes.get(field.id);
    const maritalStatus = qualifier && isOtherMaritalStatus(span, box, outside, fields, boxes);
    if (qualifier && !maritalStatus) continue;
    const complete = standalone || right <= box.left + 1 ? caption : wrappedCaption(span, box, outside);
    // Keep both widget IDs usable when a PDF draws one field more than once.
    for (const widget of matches) {
      const candidates = perField.get(widget) ?? [];
      candidates.push({ span, caption, complete, maritalStatus, standalone });
      perField.set(widget, candidates);
    }
  }
  for (const [field, candidates] of perField) {
    if (candidates.length !== 1) continue;
    const { span, caption, complete, maritalStatus, standalone } = candidates[0];
    const metadata = readableFieldLabel(field);
    // Replace metadata only when it matches the exact fragment we were able to complete.
    const fragment = caption.replace(/[^\p{L}\d]/gu, "").toLowerCase();
    const metadataText = metadata?.replace(/[^\p{L}\d]/gu, "").toLowerCase();
    if (standalone && (!metadata || fragment === metadataText)) {
      const [en, es, helpEn, helpEs] = standalone;
      labels.set(field, { titles: { en, es }, ...(helpEs && { helpByLanguage: { en: helpEn, es: helpEs } }) });
      continue;
    }
    if (metadata && ((!maritalStatus && complete === caption) || fragment !== metadataText)) continue;
    if (maritalStatus) {
      labels.set(field, { text: "Otro estado civil/Other marital status", help: "Si marcaste «Otros», especifica tu estado civil." });
      continue;
    }
    // Leave an orphaned continuation unlabeled instead of presenting it as a complete prompt.
    if (complete === caption && /^\p{L}+[\s\p{L}]*\)\s*:\s*$/u.test(caption)) continue;

    // Offer an example only below a relevant heading in the same column.
    const means = otherDetails.test(complete) && outside.some(heading =>
      heading.top < span.top && span.top - heading.top <= 125 &&
      Math.abs(heading.left - span.left) <= 24 && subsistenceHeading.test(heading.text));
    labels.set(field, { text: complete, ...(means && {
      help: "Indica otro medio de subsistencia que cubra tus gastos durante la estancia.",
      example: "Comidas durante la estancia.",
    }) });
  }
  for (const field of fields.filter(widget => widget.fieldType === "Sig")) {
    const box = boxes.get(field.id);
    const text = box && signatureCaption(box, outside);
    if (text) labels.set(field, { text });
  }
  return labels;
}

/**
 * Label the three signature-date boxes on the W-9S using the printed Date caption.
 * @param {object[]} fields - Widgets on the current page.
 * @param {object[]} spans - The page's positioned, printed text.
 * @returns {Map<object,{titles:{en:string,es:string}}>} The labeled segments of the date.
 */
export function findW9SDateLabels(fields, spans) {
  const labels = new Map();
  if (!["W-9S", "Signature of borrower", "Date"].every(text => spans.some(span => span.text.trim() === text))) return labels;

  // The PDF prints one date caption for all three boxes and leaves their order unlabeled.
  const parts = [8, 9, 10].map(number => fields.find(field =>
    field.fieldName === "topmostSubform[0].Page1[0].f1_" + String(number).padStart(2, "0") + "[0]"));
  if (!parts.every((field, index) => field?.fieldType === "Tx" && field.maxLen === (index === 2 ? 4 : 2))) return labels;
  parts.forEach((field, index) => labels.set(field, { titles: {
    en: "Signature date · Box " + (index + 1),
    es: "Fecha de firma · Casilla " + (index + 1),
  } }));
  return labels;
}

/**
 * Recognize the VA 21-4138 from its widgets, including when the file is renamed.
 * @param {object[][]} pages - Widgets grouped by page.
 * @returns {boolean} Whether the form includes the expected VA field identifiers.
 */
export function isVaForm(pages) {
  if (!pages[0] || !pages[1]) return false;
  const first = new Set(pages[0].map(fieldKey));
  return first.has("Veterans_Beneficiary_First_Name") && first.has("VA_File_Number_If_Applicable") &&
    first.has("REMARKS") && pages[1].some(field => fieldKey(field) === "REMARKS");
}

/**
 * Get the Spanish title and instructions for a recognized field.
 * @param {object} field - The selected PDF widget.
 * @param {number} page - The widget's one-based page number.
 * @param {boolean} vaForm - Whether the document is the VA 21-4138.
 * @param {boolean} requester - Whether the widget is the W-9S requester field.
 * @returns {[string,string]|undefined} The Spanish title and help text.
 */
export function spanishGuidance(field, page, vaForm, requester) {
  if (requester) return ["Nombre y dirección de quien solicita el formulario",
    "Escribe los datos de la persona u organización que solicita el formulario, como la escuela o el prestamista. Esta parte es opcional."];
  if (!vaForm) return undefined;
  const key = fieldKey(field);
  const index = page === 2 ? 2 : 1;

  // Some widgets share a field name, with the occurrence or page indicating the purpose.
  if (key === "EMAIL_ADDRESS") {
    const line = field.fieldName.endsWith("[1]") ? 2 : 1;
    return ["Correo electrónico · Línea " + line, line === 1
      ? "Si quieres facilitar un correo electrónico, empieza a escribirlo en esta línea."
      : "Usa esta línea si necesitas continuar el mismo correo electrónico."];
  }
  if (key === "REMARKS") return [index === 1 ? "Observaciones" : "Observaciones (continuación)", index === 1
    ? "Describe en tus propias palabras los hechos que quieres comunicar. Puedes escribir en español y traducir la respuesta al inglés."
    : "Usa este campo para continuar la declaración de la primera página. Puedes escribir en español y traducir al inglés."];
  if (Object.hasOwn(dateParts, key)) {
    const [part, format] = dateParts[key];
    const title = index === 1 ? "Fecha de nacimiento" : "Fecha de firma";
    return [title + " · " + part, "Escribe el " + part.toLowerCase() + " con " + format + "."];
  }
  if (index === 2 && key.startsWith("VETERANSSOCIALSECURITYNUMBER") && Object.hasOwn(vaFields, key)) {
    return [vaFields[key][0], "El PDF reserva este campo para mostrar el dato de la primera página."];
  }
  return Object.hasOwn(vaFields, key) ? vaFields[key] : undefined;
}
