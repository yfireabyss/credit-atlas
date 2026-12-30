FROM python:3.12-slim AS crypto-builder
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir cython
WORKDIR /build
COPY backend_py/app/_token_crypto.py ./
RUN python -m cython -3 _token_crypto.py -o _token_crypto.c \
    && gcc -shared -fPIC -O2 -I/usr/local/include/python3.12 _token_crypto.c \
       -o _token_crypto.cpython-312-x86_64-linux-gnu.so

FROM python:3.12-slim

# 容器内无头浏览器：DeepSeek web 端「手机号 + 密码」登录必须在真实 chromium 里完成。
# 网页端 userToken 与 deviceId / 风控 cookie 绑定，登录接口带 shumei 图形验证与设备指纹，
# 纯 HTTP POST 拿不到会话；只有浏览器跑完登录流程才能取出可复用的凭据。
# 不用系统 chromium（Debian trixie 的版本与 playwright 驱动容易对不上），统一装 playwright 自带那份。
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app
COPY backend_py/requirements.txt /app/requirements.txt
ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
ARG PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright
RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true; \
    pip install --no-cache-dir -i ${PIP_INDEX_URL} -r requirements.txt \
    && apt-get update && apt-get install -y --no-install-recommends libatomic1 \
    && python -m playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*

COPY backend_py/app ./app
COPY --from=crypto-builder /build/_token_crypto.cpython-312-x86_64-linux-gnu.so ./app/
# 加密模块以编译产物（.so）随镜像发布；源码不进发行镜像（构建上下文里即使有也删掉）
RUN rm -f /app/app/_token_crypto.py && ls /app/app/_token_crypto*.so
# 版本号 / 源码指纹 / 变更记录随镜像一起发布：/health 与 /api/system/version 据此回报当前版本
COPY VERSION /app/VERSION
COPY deploy/manifest.json /app/manifest.json
COPY CHANGELOG.md /app/CHANGELOG.md
ARG APP_VERSION=
ARG APP_COMMIT=
ARG APP_BUILD_TIME=
ENV APP_VERSION=${APP_VERSION} APP_COMMIT=${APP_COMMIT} APP_BUILD_TIME=${APP_BUILD_TIME}

ENV TZ=Asia/Shanghai \
    PORT=3100 \
    DATA_DIR=/app/data \
    PLUGIN_DIR=/app/plugins \
    USER_PLUGIN_DIR=/app/data/plugins \
    MYSQL_HOST=mysql \
    DEEPSEEK_WEB_HEADLESS=1 \
    UVICORN_WORKERS=2 \
    DEEPSEEK_WEB_PROFILE_DIR=/app/data/deepseek-web-profiles

EXPOSE 3100

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3100/health', timeout=3).read()"

CMD ["sh", "-c", "exec python -m uvicorn app.main:app --host 0.0.0.0 --port 3100 --workers ${UVICORN_WORKERS:-2}"]
