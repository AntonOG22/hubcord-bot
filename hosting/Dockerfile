FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates iptables && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY . .
# Bots run as other users inside this container: they must not be able to read the platform code. Only the two guard files they load on start stay readable.
RUN chgrp -R 1000 /app && chmod -R u+rwX,g+rX,o-rwx /app && chmod a+x /app /app/lib /app/lib/guard-py && chmod a+r /app/lib/guard-node.js /app/lib/guard-py/sitecustomize.py
# Optional extra "scan" (only started when EXTRA_SCAN=1): own user/group 5000, its folder readable only by that group (bots cannot read it).
RUN groupadd -g 5000 scan && useradd -u 5000 -g 5000 -M -s /usr/sbin/nologin scan && chgrp -R 5000 /app/extras && chmod -R u+rwX,g+rX,o-rwx /app/extras
ENV NODE_ENV=production
CMD ["node", "start.js"]
