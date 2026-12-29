FROM node:24-bookworm-slim
WORKDIR /app
COPY frontend/package.json ./
COPY frontend/server.js ./frontend/server.js
COPY lib/console.js ./lib/console.js
ENV PORT=8080 \
    API_TARGET=http://credit-mcp:3100
EXPOSE 8080
CMD ["node", "frontend/server.js"]
