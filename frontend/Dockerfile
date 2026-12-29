FROM python:3.12-slim
WORKDIR /app
COPY frontend/server.py ./
COPY frontend/console.html ./
ENV PORT=8080 \
    API_TARGET=http://credit-pool-service-mcp:3100
EXPOSE 8080
CMD ["python", "server.py"]
