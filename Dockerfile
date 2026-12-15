FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* && git config --global url."https://github.com/".insteadOf "ssh://git@github.com/"
WORKDIR /app
RUN git init && git remote add origin https://github.com/finereli/whatsapp-mcp.git && git fetch --depth 1 origin 91d461a583b36f6a0d1de48e5b4decaa087e0131 && git checkout --detach FETCH_HEAD && npm ci --no-audit --no-fund
RUN sed -i 's/exec npx wrangler dev/exec node --max-old-space-size=192 node_modules\/wrangler\/bin\/wrangler.js dev/' docker/entrypoint.sh
ENV PORT=8787 OPEN_SIGNUP=false NODE_OPTIONS=--max-old-space-size=192
EXPOSE 8787
ENTRYPOINT ["sh","-c","export PUBLIC_HOST=${RENDER_EXTERNAL_HOSTNAME:-localhost}; unset OPEN_SIGNUP; exec sh docker/entrypoint.sh"]
