FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates && rm -rf /var/lib/apt/lists/* \
 && useradd -r -u 1000 -M -s /usr/sbin/nologin panel
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
RUN chmod -R a+rX /app
ENV NODE_ENV=production
CMD ["node", "start.js"]
