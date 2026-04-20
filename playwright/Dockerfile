FROM node:20-alpine
WORKDIR /app

# Playwright 브라우저 의존성 설치
RUN apk add --no-cache \
    chromium \
    nss \
    freetype \
    harfbuzz \
    ca-certificates \
    ttf-freefont

ENV PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/chromium-browser
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN addgroup -S autoqa && adduser -S autoqa -G autoqa && \
    chown -R autoqa:autoqa /app

USER autoqa

EXPOSE 3001
CMD ["node", "./bin/www"]
