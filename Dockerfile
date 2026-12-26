# Famelack Live TV addon — zero-dependency Node.js image.
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# No npm dependencies: copy the source as-is.
COPY package.json server.js ./
COPY src ./src
COPY scripts ./scripts

# The optional disk caches (Famelack JSON in .cache/famelack, reduced Open-EPG
# guides in .cache/open-epg) live here; mount a volume on /app/.cache to keep
# them between container restarts.
RUN mkdir -p /app/.cache/famelack /app/.cache/open-epg && chown -R node:node /app
USER node

ENV PORT=7000
ENV HOST=0.0.0.0
EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 7000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
