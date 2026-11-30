# Form Bridge

Form Bridge helps Spanish speakers understand and fill out English PDF forms. It locates editable fields, explains what they ask for, and translates draft answers for review before applying them to a downloadable copy of the original form. The interface supports English and Spanish.

The browser runs the PDF viewer and OCR. On supported desktop Chrome, Firebase AI Logic uses Gemini Nano on the device. Where cloud assistance is available, the app asks for confirmation before sending selected text or approved PDF excerpts to Firebase AI Logic with App Check. The interface displays the inference source and timing.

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

## Install on a Linux server

Use a Linux server with Docker Engine, Git, Bash, OpenSSH, curl, and `flock` from util-linux. Use root privileges to install packages and configure system services. Use the same account for the checkout, SSH key, and deployments, and make sure it can run Docker. The Docker image includes Node.js 24 and the application dependencies.

### 1. Prepare the server

Follow the [Docker Engine installation guide](https://docs.docker.com/engine/install/) for your distribution. On Debian or Ubuntu, install the remaining tools with the commands below. On other distributions, use the equivalent packages.

```sh
apt-get update
apt-get install -y bash git openssh-client curl util-linux
```

On a systemd host with a system-wide Docker installation, run `systemctl enable --now docker` if needed. Run `docker info` from the deployment account to verify that it can reach the daemon.

### 2. Clone the repository

For a private GitHub repository, create a dedicated key on the server if you do not already have one in this location.

```sh
install -d -m 700 "$HOME/.ssh"
ssh-keygen -t ed25519 -f "$HOME/.ssh/form-bridge-deploy" -C "form-bridge-deploy"
cat "$HOME/.ssh/form-bridge-deploy.pub"
```

Add the contents of the `.pub` file under **Settings → Deploy keys** in GitHub and leave write access off. If SSH asks you to trust the GitHub host on first use, compare the displayed fingerprint with [GitHub’s published SSH fingerprints](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints). See [Managing deploy keys](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys).

```sh
GIT_SSH_COMMAND="ssh -i \"$HOME/.ssh/form-bridge-deploy\" -o IdentitiesOnly=yes" \
  git clone --branch main git@github.com:chok68/form-bridge.git "$HOME/form-bridge"
```

For a public checkout, clone with the repository’s HTTPS URL. If you already have a checkout, use it on the `main` branch with `origin` pointing to the repository you deploy.

### 3. Configure Firebase cloud assistance (optional)

The viewer, OCR, and supported on-device features can run without this configuration. To enable cloud assistance, set up Firebase AI Logic with the Gemini Developer API and register your Firebase Web App with App Check using a reCAPTCHA Enterprise web key for the public hostname. See [Firebase’s App Check setup](https://firebase.google.com/docs/app-check/web/recaptcha-enterprise-provider).

As root, create `/etc/form-bridge` with `install -d -m 0750 /etc/form-bridge`, then create `/etc/form-bridge/firebase.env` with the following single line. Replace the placeholders with the public Web App configuration and the reCAPTCHA site key. Docker reads the JSON as the literal variable value, so leave out shell quotes around the entire value. See also the [example JSON](prototypes/nano/firebase.example.json).

```dotenv
FORM_BRIDGE_FIREBASE_CONFIG={"firebase":{"apiKey":"YOUR_FIREBASE_WEB_API_KEY","appId":"YOUR_FIREBASE_WEB_APP_ID","projectId":"YOUR_FIREBASE_PROJECT_ID"},"appCheckSiteKey":"YOUR_RECAPTCHA_ENTERPRISE_SITE_KEY","enableAppCheckDebug":false}
```

The deployment account needs read access to this file. The app exposes these public settings to the browser at `/config.json`. Keep debug tokens, service account keys, and other private credentials out of the file.

### 4. Deploy and verify

The repository includes [`deploy-kamatera.sh`](deploy-kamatera.sh). It uses Docker and Git and runs on a generic Linux host. Use the same command for the first installation and later updates.

```sh
cd "$HOME/form-bridge"
bash ./deploy-kamatera.sh
curl -fsS -o /dev/null http://127.0.0.1:8080/
curl -fsS -o /dev/null http://127.0.0.1:8080/config.json
```

The script pulls `main` with a fast-forward-only update, builds the image, and starts the container with Docker’s `unless-stopped` restart policy. The service listens on the host’s loopback interface at `127.0.0.1:8080`. If the replacement fails its HTTP checks and a previous image is available, the script attempts to restore it, without keeping a second container.

The default checkout is `$HOME/form-bridge`. Set `FORM_BRIDGE_REPO_DIR` for a different path and `FORM_BRIDGE_DEPLOY_KEY` for a different SSH key. On servers with an existing copy at `$HOME/deploy-kamatera.sh`, you can also run that copy directly. For troubleshooting, use `docker logs --tail 100 form-bridge`.

### 5. Publish with HTTPS

Point your hostname’s DNS record to the server and allow inbound TCP ports 80 and 443. Install Nginx and Certbot with the Nginx plugin using [Certbot’s instructions](https://certbot.eff.org/instructions) for your distribution. Add this server block in a file included by Nginx, such as `/etc/nginx/conf.d/form-bridge.conf`. Replace `forms.example.com` with your hostname.

```nginx
server {
    listen 80;
    server_name forms.example.com;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

Start Nginx using your distribution’s service manager, then validate and reload the configuration before requesting a certificate. The example uses systemd. On other hosts, use the equivalent reload command.

```sh
nginx -t && systemctl reload nginx
certbot --nginx -d forms.example.com --redirect
certbot renew --dry-run
curl -fsS -o /dev/null https://forms.example.com/
```

Open the HTTPS URL in a browser and confirm that a sample PDF loads. If you enabled cloud assistance, try it with sample text and check that the interface identifies Firebase and shows App Check verification.

## Checks

```sh
npm run check --prefix prototypes/nano
npm run check --prefix prototypes/pdf-engine
```

The Nano check exercises the bundled SDK with simulated Chrome and Firebase endpoints. The PDF check saves and reopens answers in the five bundled sample forms. The checks run without a Firebase project.

## License

Project source code is available under [Apache 2.0](LICENSE). The PDFs bundled for testing are blank forms issued by the IRS (W-9S and 1040), the Judicial Council of California (MC-030), the US Department of Veterans Affairs (21-4138), and the US General Services Administration (SF 1199A). The source code license does not change the terms of those forms or third-party dependencies.
