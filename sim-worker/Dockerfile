FROM mcr.microsoft.com/playwright:v1.52.0-noble

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm install --no-save tsx playwright

COPY tsconfig.json ./
COPY sim-worker ./sim-worker

EXPOSE 8788
CMD ["node", "--import", "tsx", "sim-worker/server.ts"]
