FROM node:20-alpine
WORKDIR /app

# Playwright + Chromium 의존성 (alpine용)
RUN apk add --no-cache \
    chromium \
    nss \
    freetype \
    harfbuzz \
    ca-certificates \
    ttf-freefont \
    tini

# 시스템 Chromium을 사용 — Playwright가 자체 다운로드를 받지 않게 한다
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser \
    CHROME_PATH=/usr/bin/chromium-browser \
    NODE_ENV=production \
    PORT=3001

# 의존성만 먼저 설치하여 캐시 레이어 활용
COPY package*.json ./
RUN if [ -f package-lock.json ]; then \
      npm ci --omit=dev; \
    else \
      npm install --omit=dev; \
    fi

# 애플리케이션 소스 복사
COPY . .

# outputs 디렉토리는 컨테이너 내부에서 쓰기 가능해야 한다
RUN mkdir -p /app/outputs && \
    addgroup -S autoqa && adduser -S autoqa -G autoqa && \
    chown -R autoqa:autoqa /app

USER autoqa

EXPOSE 3001

# tini로 PID 1 시그널 전달 → 그레이스풀 셧다운
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "src/index.js"]

