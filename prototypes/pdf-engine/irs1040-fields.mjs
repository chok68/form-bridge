// Short bilingual labels for the numbered amount boxes on the 2025 Form 1040.
const amountTitles = {
  "1a": ["Total from Forms W-2, box 1", "Total de la casilla 1 de los formularios W-2"],
  "1b": ["Household employee wages not reported on W-2", "Salarios domésticos no declarados en un W-2"],
  "1c": ["Tips not reported on line 1a", "Propinas no declaradas en la línea 1a"],
  "1d": ["Medicaid waiver payments not reported on W-2", "Pagos de exención de Medicaid no declarados en un W-2"],
  "1e": ["Taxable dependent care benefits", "Beneficios tributables por cuidado de dependientes"],
  "1f": ["Employer-provided adoption benefits", "Beneficios de adopción del empleador"],
  "1g": ["Wages from Form 8919", "Salarios del Formulario 8919"],
  "1h": ["Other earned income", "Otros ingresos del trabajo"],
  "1i": ["Nontaxable combat pay election", "Elección de paga no tributable por combate"],
  "1z": ["Total of lines 1a through 1h", "Total de las líneas 1a a 1h"],
  "2a": ["Tax-exempt interest", "Intereses exentos de impuestos"],
  "2b": ["Taxable interest", "Intereses tributables"],
  "3a": ["Qualified dividends", "Dividendos calificados"],
  "3b": ["Ordinary dividends", "Dividendos ordinarios"],
  "4a": ["IRA distributions", "Distribuciones de cuentas IRA"],
  "4b": ["Taxable amount of IRA distributions", "Importe tributable de las distribuciones de IRA"],
  "5a": ["Pensions and annuities", "Pensiones y anualidades"],
  "5b": ["Taxable amount of pensions and annuities", "Importe tributable de pensiones y anualidades"],
  "6a": ["Social Security benefits", "Beneficios del Seguro Social"],
  "6b": ["Taxable amount of Social Security benefits", "Importe tributable de los beneficios del Seguro Social"],
  "7a": ["Capital gain or loss", "Ganancia o pérdida de capital"],
  "8": ["Additional income from Schedule 1", "Ingresos adicionales del Anexo 1"],
  "9": ["Total income", "Ingreso total"],
  "10": ["Adjustments to income from Schedule 1", "Ajustes al ingreso del Anexo 1"],
  "11a": ["Adjusted gross income", "Ingreso bruto ajustado"],
  "11b": ["Adjusted gross income from line 11a", "Ingreso bruto ajustado de la línea 11a"],
  "12e": ["Standard or itemized deductions", "Deducción estándar o deducciones detalladas"],
  "13a": ["Qualified business income deduction", "Deducción por ingreso calificado de negocio"],
  "13b": ["Additional deductions from Schedule 1-A", "Deducciones adicionales del Anexo 1-A"],
  "14": ["Total of lines 12e, 13a, and 13b", "Total de las líneas 12e, 13a y 13b"],
  "15": ["Taxable income", "Ingreso tributable"],
  "16": ["Tax", "Impuesto"],
  "17": ["Amount from Schedule 2, line 3", "Importe de la línea 3 del Anexo 2"],
  "18": ["Total of lines 16 and 17", "Total de las líneas 16 y 17"],
  "19": ["Child tax credit or credit for other dependents", "Crédito tributario por hijos u otros dependientes"],
  "20": ["Amount from Schedule 3, line 8", "Importe de la línea 8 del Anexo 3"],
  "21": ["Total of lines 19 and 20", "Total de las líneas 19 y 20"],
  "22": ["Difference between lines 18 and 21", "Diferencia entre las líneas 18 y 21"],
  "23": ["Other taxes from Schedule 2", "Otros impuestos del Anexo 2"],
  "24": ["Total tax", "Impuesto total"],
  "25a": ["Federal income tax withheld on Forms W-2", "Impuesto federal retenido en formularios W-2"],
  "25b": ["Federal income tax withheld on Forms 1099", "Impuesto federal retenido en formularios 1099"],
  "25c": ["Federal income tax withheld on other forms", "Impuesto federal retenido en otros formularios"],
  "25d": ["Total federal income tax withheld", "Total del impuesto federal retenido"],
  "26": ["Estimated tax payments and amount applied from prior return", "Pagos de impuesto estimado y saldo aplicado del año anterior"],
  "27a": ["Earned income credit (EIC)", "Crédito por ingreso del trabajo (EIC)"],
  "28": ["Additional child tax credit (ACTC)", "Crédito tributario adicional por hijos (ACTC)"],
  "29": ["American opportunity credit", "Crédito de oportunidad para los estadounidenses"],
  "30": ["Refundable adoption credit", "Crédito por adopción reembolsable"],
  "31": ["Amount from Schedule 3, line 15", "Importe de la línea 15 del Anexo 3"],
  "32": ["Other payments and refundable credits", "Otros pagos y créditos reembolsables"],
  "33": ["Total payments", "Total de pagos"],
  "34": ["Overpayment", "Importe pagado en exceso"],
  "35a": ["Amount to be refunded", "Importe que se solicita como reembolso"],
  "36": ["Amount applied to next year’s estimated tax", "Importe aplicado al impuesto estimado del próximo año"],
  "37": ["Amount owed", "Importe adeudado"],
  "38": ["Estimated tax penalty", "Multa por pago insuficiente del impuesto estimado"],
};

// The first page distinguishes the two name rows and the U.S. and foreign address fields.
const identityTitles = {
  "14": ["Your first name and middle initial", "Nombre e inicial del segundo nombre del contribuyente"],
  "15": ["Your last name", "Apellido del contribuyente"],
  "16": ["Your Social Security number", "Número de Seguro Social del contribuyente"],
  "17": ["Spouse’s first name and middle initial", "Nombre e inicial del segundo nombre del cónyuge"],
  "18": ["Spouse’s last name", "Apellido del cónyuge"],
  "19": ["Spouse’s Social Security number", "Número de Seguro Social del cónyuge"],
  "20": ["Home address (number and street)", "Domicilio (número y calle)"],
  "21": ["Apartment number", "Número de apartamento"],
  "22": ["City, town, or post office", "Ciudad, localidad u oficina postal"],
  "23": ["State", "Estado"],
  "24": ["ZIP code", "Código postal de EE. UU."],
  "25": ["Foreign country", "País extranjero"],
  "26": ["Foreign province, state, or county", "Provincia, estado o condado en el extranjero"],
  "27": ["Foreign postal code", "Código postal extranjero"],
};

/**
 * Match the 2025 Form 1040 identity and numbered amount widgets to their printed labels.
 * @param {object[]} fields - PDF.js widgets for the page.
 * @param {Map<string,object>} boxes - Widget rectangles in PDF page points.
 * @param {object[]} spans - Printed text and rectangles in the same coordinates.
 * @returns {Map<object,{titles:{en:string,es:string}}>} Bilingual titles for verified widgets.
 */
export function findIRS1040Labels(fields, boxes, spans) {
  const labels = new Map();
  const heading = spans.some(span => span.text.trim() === "Form 1040 (2025)");
  const splitHeading = spans.some(span => span.top < 90 && span.text.trim() === "1040") &&
    spans.some(span => /^\(2025\) Created\b/u.test(span.text.trim()));
  if (!heading && !splitHeading) return labels;

  // Identity fields use verified widget names, while amount fields use their printed row codes.
  const markers = spans.map(span => ({ ...span, line: span.text.trim() }))
    .filter(span => Object.hasOwn(amountTitles, span.line));
  for (const field of fields) {
    if (field.fieldType !== "Tx") continue;
    const identity = /^topmostSubform\[0\]\.Page1\[0\]\.(?:f1_(1[4-9])|Address_ReadOrder\[0\]\.f1_(2[0-7]))\[0\]$/u.exec(field.fieldName);
    if (identity) {
      const [en, es] = identityTitles[identity[1] ?? identity[2]];
      labels.set(field, { titles: { en, es } });
      continue;
    }

    // Only a row code on the same line and just before the box can name that amount field.
    const box = boxes.get(field.id);
    if (!box || !/^topmostSubform\[0\]\.Page[12]\[0\]\.f[12]_\d+\[0\]$/u.test(field.fieldName) ||
      box.width < 70 || box.width > 74) continue;
    const candidates = markers.filter(span => {
      const gap = box.left - span.left - span.width;
      const rowDistance = Math.abs(span.top + span.height / 2 - box.top - box.height / 2);
      return gap >= 2 && gap <= 10 && rowDistance <= 3;
    });
    if (candidates.length !== 1) continue;
    const { line } = candidates[0];
    const [en, es] = amountTitles[line];
    labels.set(field, { titles: { en: line + " · " + en, es: line + " · " + es } });
  }
  return labels;
}
