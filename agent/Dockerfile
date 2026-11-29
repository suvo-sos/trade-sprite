# Trade Sprite agent — plain Node.js worker, no build step, no port.
# Runs `node index.js` in a loop against the live dashboard
# (DASHBOARD_URL env). Paper trading only, no real money.
FROM node:24-slim
WORKDIR /app
COPY package.json index.js ./
CMD ["node", "index.js"]
