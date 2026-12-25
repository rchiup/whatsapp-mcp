FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY *.mjs ./
COPY business-pilot/schema.sql ./business-pilot/
ENV NODE_ENV=production PORT=8787 NODE_OPTIONS=--max-old-space-size=192
USER node
EXPOSE 8787
CMD ["node","server.mjs"]
