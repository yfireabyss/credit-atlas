FROM python:3.12-slim

WORKDIR /app
COPY backend_py/requirements.txt /app/requirements.txt
ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
RUN pip install --no-cache-dir -i ${PIP_INDEX_URL} -r requirements.txt
COPY backend_py/app ./app
# 版本号 / 源码指纹 / 变更记录随镜像一起发布：/health 与 /api/system/version 据此回报当前版本
COPY VERSION /app/VERSION
COPY deploy/manifest.json /app/manifest.json
COPY CHANGELOG.md /app/CHANGELOG.md
ARG APP_VERSION=dev
ARG APP_COMMIT=
ARG APP_BUILD_TIME=
ENV APP_VERSION=${APP_VERSION} APP_COMMIT=${APP_COMMIT} APP_BUILD_TIME=${APP_BUILD_TIME}

ENV PORT=3100 \
    DATA_DIR=/app/data \
    PLUGIN_DIR=/app/plugins \
    USER_PLUGIN_DIR=/app/data/plugins \
    MYSQL_HOST=mysql

EXPOSE 3100

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3100/health', timeout=3).read()"

CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "3100"]
