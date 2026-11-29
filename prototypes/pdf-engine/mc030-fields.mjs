// The MC-030 gives its widgets internal IDs. These labels follow the printed form.
const partyLines = ["FillText35", "FillText34", "FillText32", "FillText37"];
const textFields = {
  FillText31: ["Telephone number", "Teléfono", "Escribe el teléfono en el bloque de identificación de la parte o su abogado."],
  FillText30: ["Fax number (optional)", "Fax (opcional)", "Si corresponde, escribe el número de fax."],
  FillText36: ["Email address (optional)", "Correo electrónico (opcional)", "Si quieres indicar un correo electrónico, escríbelo aquí."],
  FillText29: ["Attorney for (name)", "Persona representada", "Escribe el nombre de la persona a la que representa el abogado, si corresponde."],
  FillText27: ["Court county", "Condado del tribunal", "Escribe el condado del Tribunal Superior de California que figura en el caso."],
  FillText26: ["Court street address", "Dirección física del tribunal", "Escribe la dirección física del tribunal."],
  FillText25: ["Court mailing address", "Dirección postal del tribunal", "Escribe la dirección postal del tribunal."],
  FillText24: ["Court city and ZIP code", "Ciudad y código postal del tribunal", "Escribe la ciudad y el código postal del tribunal."],
  FillText23: ["Court branch name", "Sede judicial", "Escribe el nombre de la sede del tribunal."],
  FillText22: ["Plaintiff or petitioner", "Demandante o solicitante", "Escribe el nombre de la parte que figura como demandante o solicitante en el caso."],
  FillText21: ["Defendant or respondent", "Demandado o parte requerida", "Escribe el nombre de la parte que figura como demandada o requerida en el caso."],
  FillText15: ["Case number", "Número de caso", "Copia el número de caso tal como aparece en tus documentos del tribunal."],
  FillText19: ["Declaration", "Declaración", "Escribe el texto de tu declaración. Puedes redactarlo en español y traducirlo al inglés."],
  FillText20: ["Date", "Fecha", "Escribe la fecha de la declaración."],
  FillText18: ["Declarant’s name", "Nombre del declarante", "Escribe el nombre de la persona que hace la declaración tal como debe figurar en el PDF."],
  FillText1885: ["Other role (specify)", "Otro rol (especifica)", "Especifica el rol si marcaste «Otros»."],
};
const roles = {
  1: ["Plaintiff", "Demandante"],
  2: ["Petitioner", "Solicitante"],
  3: ["Defendant", "Demandado"],
  4: ["Respondent", "Parte requerida"],
  5: ["Other", "Otros"],
};

/**
 * Recognize the MC-030 by its field structure, including when opened as a local file.
 * @param {object[][]} pages - PDF.js widgets grouped by page.
 * @returns {boolean} Whether the widget IDs and declaration field match the MC-030.
 */
export function isMC030(pages) {
  if (pages.length !== 1) return false;
  const fields = new Map(pages[0].map(field => [field.fieldName, field]));
  return Boolean(fields.get("FillText19")?.multiLine &&
    ["FillText35", "FillText25", "FillText15", "FillText18", "FillText1885", "ResetForm"].every(name => fields.has(name)));
}

/**
 * Return a localized title for a widget from a recognized MC-030.
 * @param {object} field - The widget to label.
 * @param {"en"|"es"} language - The user's interface language.
 * @returns {{title:string,help?:string}|undefined} The field title and Spanish instructions.
 */
export function mc030Guidance(field, language) {
  const line = partyLines.indexOf(field.fieldName) + 1;
  const spanish = language === "es";
  if (line) {
    return spanish ? {
      title: "Abogado o parte · Línea " + line,
      help: "Completa esta línea del bloque de datos del abogado o de la parte sin abogado.",
    } : { title: "Attorney or party · Line " + line };
  }

  // The five roles share a PDF field name, with a distinct export value for each option.
  const role = field.fieldName === "CheckBx 2" ? roles[Number(field.exportValue)]
    : field.fieldName === "CheckBox 2" ? ["Attorney for", "Abogado de la parte"] : undefined;
  const guidance = role ?? (Object.hasOwn(textFields, field.fieldName) ? textFields[field.fieldName] : undefined);
  if (!guidance) return undefined;
  const [english, title, help = "Marca la opción si corresponde."] = guidance;
  return spanish ? { title, help } : { title: english };
}
