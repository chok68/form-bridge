# Form Bridge

Form Bridge helps Spanish speakers understand and fill out English PDF forms. It locates editable fields, explains what they ask for, and translates draft answers for review before applying them to a downloadable copy of the original form. The interface supports English and Spanish.

The browser runs the PDF viewer and OCR. On supported desktop Chrome, Firebase AI Logic uses Gemini Nano on the device. If local translation is unavailable or cannot finish, the user can explicitly send the selected text to the cloud through Firebase AI Logic with App Check. The interface displays the inference source and timing. The full document stays in the browser.

## Run locally

Install Node.js 24 and run from the repository root:

```sh
npm ci --prefix prototypes/nano
npm ci --prefix prototypes/pdf-engine
npm start --prefix prototypes/pdf-engine
```

Open <http://127.0.0.1:4173> in desktop Chrome. In the VA 21-4138 example, select the Remarks field, use the sample text, and translate it into English. Review the draft, apply it to the form, and download the filled PDF. Choose **English** in the language selector to test the English interface.

- [PDF viewer and example walkthroughs](prototypes/pdf-engine/README.md)
- [Gemini Nano playground and Firebase setup](prototypes/nano/README.md)

## Deploy on DigitalOcean App Platform

Choose this repository as the source and keep the source directory at the repository root. Create one **Web Service** using the root `Dockerfile`, with HTTP port `8080`. The container serves the viewer, its browser dependencies, and the example PDFs.

To enable cloud inference, configure Firebase AI Logic with the Gemini Developer API and register the public app hostname with reCAPTCHA Enterprise for Firebase App Check. Set the runtime environment variable `FORM_BRIDGE_FIREBASE_CONFIG` to a JSON object using the structure in [firebase.example.json](prototypes/nano/firebase.example.json). Set `enableAppCheckDebug` to `false` and include the public Web App settings and the reCAPTCHA site key. Keep any debug token or private credential out of the repository and variable. Test the **On device** and **Cloud** paths from the deployed HTTPS URL with the sample text.

## Checks

```sh
npm run check --prefix prototypes/nano
npm run check --prefix prototypes/pdf-engine
```

The Nano check exercises the bundled SDK with simulated Chrome and Firebase endpoints. The PDF check saves and reopens answers in the five bundled sample forms. The checks run without a Firebase project.

## License

Project source code is available under [Apache 2.0](LICENSE). The PDFs bundled for testing are blank forms issued by the IRS (W-9S and 1040), the Judicial Council of California (MC-030), the US Department of Veterans Affairs (21-4138), and the US General Services Administration (SF 1199A). The source code license does not change the terms of those forms or third-party dependencies.
