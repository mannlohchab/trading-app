# Production image for the TradingGurukul community service (Express on Bun, with ffmpeg for video).
FROM oven/bun:1.4.2

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4002
# The database, images and video segments. Mount a volume here.
ENV COMMUNITY_DATA_DIR=/data
RUN mkdir -p /data && chown bun:bun /data
VOLUME /data
EXPOSE 4002
USER bun

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "const response = await fetch('http://127.0.0.1:' + (process.env.PORT || '4002') + '/health', { signal: AbortSignal.timeout(4000) }); process.exit(response.ok ? 0 : 1);"]

CMD ["bun", "src/index.ts"]
