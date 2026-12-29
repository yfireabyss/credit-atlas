FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
COPY lib/console.js ./lib/
ENV PORT=8080 \
    API_BASE=http://192.168.188.11:3100 \
    FRONTEND_ORIGIN=http://192.168.188.11:18080
EXPOSE 8080
CMD ["node", "server.js"]
