FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
COPY web ./web
USER node
EXPOSE 8090/tcp 40000-40100/udp
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- "http://127.0.0.1:${OC_PORT:-8090}/healthz" || exit 1
CMD ["node", "src/index.js"]
