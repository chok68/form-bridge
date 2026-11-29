# Form Bridge Nano Playground

A Firebase AI Logic proof of concept for explaining an English W-9S field in
Spanish. The model receives the public field description. The playground
formats the entered requester name and address as two lines, preserving
their text and trimming surrounding whitespace. It displays the SDK's
inference source and timings for each run.

## Run on a compatible desktop Chrome

From the project root:

```sh
npm ci --prefix prototypes/nano
npm start --prefix prototypes/nano
```

Open [http://127.0.0.1:4174](http://127.0.0.1:4174) and select **Run on device**.
The first click may trigger a model download. Repeat the request with the same
input to compare the setup and inference timings under **Run timings**.

The app bundles Firebase 13.4.0 locally. Its local-only mode uses placeholder
app metadata because the SDK constructor requires it. Requests in this mode
never fall back to the cloud. Follow the current [Firebase web setup
instructions](https://firebase.google.com/docs/ai-logic/hybrid/web/get-started)
if Chrome reports that the on-device model is unavailable.

## Enable optional cloud fallback

Copy `firebase.example.json` to `firebase.local.json` and provide the public
options for a Firebase web app with AI Logic and App Check configured.
Use the Gemini Developer API backend. Both prototype servers read this file.

For localhost, set `enableAppCheckDebug` to `true` and register the token
printed by the SDK in the browser console. The reCAPTCHA Enterprise site key
is optional for this loopback-only test. Follow the [App Check debug
instructions](https://firebase.google.com/docs/app-check/web/debug-provider)
and keep the debug token in the browser and Firebase Console.

For a deployed browser app, configure its reCAPTCHA Enterprise site key and
register the app with that provider. The debug option applies only to loopback
origins.

Select **Test Firebase with sample text** to force a cloud-only translation.
The Playground obtains an App Check token before passing the fictitious text
to Firebase AI Logic. A successful run displays **Cloud** as the inference
source and reports setup and inference timings. A rejected token exchange
stops the request before the text is sent.

**Run with cloud fallback** may send the public field description to Firebase.
The entered requester details stay in the browser. The reported source comes from
the response, so a cloud-enabled run can still report **On device**. In hybrid
mode the app starts model preparation without waiting for the download. The
setup timing in this mode excludes background download time.

## Automated check

```sh
npm run check --prefix prototypes/nano
```

The check executes the bundled Firebase SDK against a simulated Chrome Prompt
API and simulated App Check and Firebase HTTP exchanges. It verifies that
local inference makes zero HTTP requests, a rejected App Check exchange
blocks translation, and the SDK sends the issued App Check token with cloud
inference. Use **Test Firebase with sample text** to verify the real endpoints
after configuring the project.
