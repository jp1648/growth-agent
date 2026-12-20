FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit
COPY contracts.mjs planner.mjs store.mjs engine.mjs ./
COPY worker/ worker/
COPY examples/feed.json examples/
CMD ["node","worker/server.mjs"]
