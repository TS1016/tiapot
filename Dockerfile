FROM node:22-bookworm-slim
WORKDIR /app
# better-sqlite3 通常有預先編譯好的版本；萬一沒有，這些工具讓它能自己編譯
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV NODE_ENV=production
# 啟動時先註冊指令（失敗也照常啟動），再跑 bot
CMD ["sh", "-c", "node src/deploy-commands.js; exec node src/index.js"]
