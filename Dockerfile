# 基于 Python 3.12：Credit Atlas 后端（FastAPI + Uvicorn）
FROM python:3.12-slim
WORKDIR /app
COPY backend_py/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY backend_py/app ./app
ENV PORT=3100 DATA_DIR=/app/data PLUGIN_DIR=/app/plugins USER_PLUGIN_DIR=/app/data/plugins MYSQL_HOST=mysql
EXPOSE 3100
CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "3100"]
