# Form Bridge PDF Engine

This proof of concept locates real fields in a fillable PDF and draws the overlay
and connector from the document's coordinates. The viewer opens the five project
samples or a local PDF. It runs the PDF engine in the browser.

## Run

From the project root, with Node.js 22.13+ or 24+:

```sh
npm ci --prefix prototypes/pdf-engine
npm ci --prefix prototypes/nano
npm start --prefix prototypes/pdf-engine
```

Open http://127.0.0.1:4173. The first visit opens the Spanish interface and
highlights the first visible editable field in the VA 21-4138 sample. Use **Idioma de la
interfaz** to switch to English. The viewer remembers that choice, and switching
keeps the open form and its drafts.

To preview the viewer on a phone or tablet on the same network, run
`npm run lan --prefix prototypes/pdf-engine` and open the printed URL. If the
computer has more than one private IPv4 address, set `FORM_BRIDGE_HOST` to the
one on the phone or tablet's network. The PDF viewer and basic validation work
over this HTTP preview. Built-in Nano depends on browser and device support.

The VA 21-4138 has Spanish titles and instructions for every detected field,
including when the same form is opened from a differently named file. The W-9S
pilot provides Spanish guidance for the requester field. The MC-030 has
bilingual titles and Spanish instructions for its editable fields, including
when it is opened as a local file. The 2025 Form 1040 shows bilingual titles
for its numbered amount boxes. For other uploaded PDFs,
the viewer displays readable field labels from PDF.js in the panel, cards, and
review. It selects the appropriate side of recognizable Spanish–English labels
and can use a clearly attached printed caption when the metadata is opaque.
**Explicar este campo en español** uses the label for additional on-device
guidance when Chrome's model is available. The viewer can associate an inline
label immediately to a field's left as well as a label above it, including text
that shares a span with a checkbox symbol. Widgets with the same name and
nearly identical positions share the caption. If the last line of a wrapped
caption has an identifiable numbered lead in the same column, the explanation
uses the complete caption. Postal and country codes are accepted in the
explanation only when the source label supports them.
The translation panel offers sample text only when it recognizes a relevant
example for that field, such as a declaration or other means of subsistence.

Tesseract scans each visited page of every PDF, including PDFs with embedded
text. The active page has a teal frame and an OCR toast reports when reading
starts and ends. Tesseract runs in a browser worker using the English and
Spanish language files served locally by the app.

When three or more editable fields on the current page still have no label,
**Identificar campos de esta página con Nano** compares local image crops
with candidate labels from PDF.js and Tesseract. It receives the widget
position and each source fragment's position in the same crop. Labels with
unreliable associations remain unnamed.
The viewer groups nearby fields and renders them in 768 × 768 PNG crops so
small labels are larger in the image. It includes additional rows in one crop
when they fit at the same scale. Numbered markers identify the requested
fields in each crop. Editable PDF annotations are disabled and the crops stay
on the device. The viewer uses nearby printed text to check Nano's suggestions
when the PDF exposes that text. Returned names are marked as suggestions and leave widget values
intact. On the 2025 Form 1040, the taxpayer and spouse identity fields and
address fields already have verified bilingual labels. W-9S labels are
available directly from the PDF.
While Nano works, an amber dashed outline highlights its active widgets and
**Ver grupo activo** scrolls to them without changing the selected field.
The active labels in the viewer display a sparkle badge.
A brief toast describes each local inference call and its outcome.

**Contexto del formulario y del campo** shows the printed title, section,
and relevant text when PDF.js can read them. **Explicar este campo en
español** uses those excerpts locally to explain the field and, when the
printed context supports it, summarize the form's purpose. Widget values and
drafts are excluded. The active field's identification, PDF reference,
explanation, and action appear together, immediately above the editor. With
Nano ready, focusing a field can request its own local explanation. An
unnamed field uses a single-widget crop and available PDF.js and OCR text.
Field requests take priority after the current page batch. Page tools and
form context are below the editor. OCR provides context for scanned pages
and does not create editable form fields.

For the VA sample, try **Usar texto de ejemplo**, **Traducir al inglés**, then
**Revisar en español**. This last action translates the current English draft
back into Spanish for comparison. Editing the English draft invalidates any
reading of the older value. Use **Aplicar al PDF** to write the English answer.
If local inference is unavailable, each Firebase action asks permission to send
the text used by that action.

The lower cards follow visual order by row, and **Campo siguiente** and **Campo
anterior** move across pages. Under **OCR y análisis de la página**, use
**Ordenar campos con Nano** to let the local image model suggest a reading order
based on the marked fields and printed layout on the current page. A complete
suggestion updates the navigation and opens its first field if you have stayed on
the same field. The image excludes editable field values. Signature fields can be located from their cards
and are excluded from the editable-field count. **Revisar formulario** shows
applied answers and unapplied drafts. In the Spanish
interface it also shows available Spanish readings alongside the exact English
answer. **Descargar copia del PDF** exports the applied values as an editable
copy of the original English form.

The header shows the running viewer version. After updating the project, restart
the viewer server and reload the Chrome tab to load that version.

## W-9S assistance pilot

In the bundled W-9S, select **Requester's name and address**. On
compatible desktop Chrome, use **Explain in Spanish** to request guidance
through Firebase AI Logic in on-device mode. That request contains the public
field description. Enter the name and address, or select **Use sample details**
for a fictitious example. Both details appear automatically in the editable
**Field value**. Use **Apply answer** to write it to the PDF.

**Suggest address correction** asks the on-device model to review the mailing
address. The request includes the address only. Use **Use suggestion** to
accept the proposed edit, then apply the result to the PDF. The tool preserves
numeric components, and the user reviews any uncertain details. Entering,
applying, and exporting values also work without model access.

## Multiline text translation

Open a local fillable PDF or choose a sample, then select an editable multiline
text field. The viewer recognizes these fields from the PDF and selects a single
prominent text area by default when there is one. Try the declaration in the
MC-030 or Remarks in the VA 21-4138. Enter Spanish text or choose **Use sample
text**, then select **Translate to English**.

Gemini Nano translates the text you entered on the device through Firebase AI
Logic. Review the editable **English draft** against the original. The review
shows missing or changed numerals and compares AM/PM against the source. It can
offer a direct fix for a spelled-out count or an added AM/PM. Resolve any
differences before applying. Where the widget specifies a fixed font size, the
viewer estimates whether the English draft fits in the available space.

## Measure local Nano latency

Record a Chrome DevTools Performance trace while translating the VA sample's
Remarks field or using **Order fields with Nano**. Under **Timings**, look for
`Form Bridge Nano translation` and `Form Bridge Nano order`. The measurements
include model readiness, time to the first translation fragment, order queue
wait, PDF rendering, PNG and Base64 encoding, the SDK response, and the validated
result. The SDK response measurement includes the SDK's own image decoding for
visual requests. Queue wait and model readiness can overlap. Compare the first
run with repeated runs using the same PDF and sample text.

## Firebase fallback

Configure and test Firebase using the [Nano Playground](../nano/README.md).
The viewer offers **Translate with Firebase** when the configuration is present
and Chrome's on-device translation is unavailable or unable to finish. The
confirmation sends the Spanish text for the selected field. Once the request
completes, **Cloud** appears next to the inference time and the result goes
through the same draft review and **Apply answer** flow.

## Check

```sh
npm run check --prefix prototypes/pdf-engine
```

The check reads the five samples, applies fictitious text and an available
checkbox, saves in memory, and reopens the result to verify the answers, field
positions, and page count. The checks exercise text assistance on the W-9S,
MC-030, and VA 21-4138. Set `FORM_BRIDGE_CHECK_OUTPUT` to a directory to keep
the test copies.

This version edits AcroForm text fields and checkboxes. It uses the AcroForm
portion of hybrid documents and respects their form filling permissions.
XFA-only layouts, password prompts, signatures, and PDF scripting are outside
this proof of concept.
