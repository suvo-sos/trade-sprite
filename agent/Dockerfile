# Trade Sprite agent — plain Node.js worker, no build step, no port.
# Runs `node index.js` in a loop against the live dashboard
# (DASHBOARD_URL env). Paper trading only, no real money.
FROM node:24-slim
WORKDIR /app
# NOTE: flyctl builds from the repo root (the --config flag does not
# change the build context), so paths here are repo-root relative.
COPY agent/package.json agent/index.js ./
CMD ["node", "index.js"]
