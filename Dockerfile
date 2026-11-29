FROM node:24-bookworm-slim
WORKDIR /app

# Cache locked dependencies independently of changes to source and PDF samples.
COPY prototypes/nano/package*.json ./prototypes/nano/
COPY prototypes/pdf-engine/package*.json ./prototypes/pdf-engine/
RUN npm ci --omit=dev --prefix prototypes/nano \
    && npm ci --omit=dev --prefix prototypes/pdf-engine

# Copy the two runtime modules and the blank example forms.
COPY prototypes/nano/ ./prototypes/nano/
COPY prototypes/pdf-engine/ ./prototypes/pdf-engine/
COPY docs/pdf-samples/ ./docs/pdf-samples/

ENV NODE_ENV=production FORM_BRIDGE_HOST=0.0.0.0 PORT=8080
EXPOSE 8080
USER node
CMD ["node", "prototypes/pdf-engine/server.mjs"]
