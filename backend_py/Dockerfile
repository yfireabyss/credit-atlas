FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY backend_py/app ./app

ENV PORT=3100 \
    DATA_DIR=/app/data \
    PLUGIN_DIR=/app/plugins \
    USER_PLUGIN_DIR=/app/data/plugins \
    MYSQL_HOST=mysql

EXPOSE 3100

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3100/health', timeout=3).read()"

CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "3100"]
