FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* && git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.mjs storage.mjs oauth.mjs send.mjs contacts.mjs business.mjs ./
ENV PORT=8787 NODE_OPTIONS=--max-old-space-size=192
EXPOSE 8787
CMD ["node","server.mjs"]


