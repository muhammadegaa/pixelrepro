# PixelRepro Production Container (ready for ClawCloud Run / Nebius AI Cloud VM / any Docker host)
FROM mcr.microsoft.com/playwright/python:v1.52.0-noble

LABEL org.opencontainers.image.source="https://github.com/muhammadegaa/pixelrepro"
LABEL org.opencontainers.image.description="Raw bug video to verified Playwright test, root cause, and auto-verified RED->GREEN fix"
LABEL org.opencontainers.image.licenses="MIT"

RUN apt-get update && apt-get install -y --no-install-recommends curl ffmpeg git ca-certificates \
  && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
  && apt-get install -y --no-install-recommends nodejs \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m pip install --no-cache-dir --break-system-packages playwright==1.52.0 \
  && python3 -c "from playwright.sync_api import sync_playwright; print('playwright-python OK')" \
  && ln -sf "$(command -v python3)" /usr/local/bin/pixelrepro-python3

WORKDIR /app
COPY . .

# Ensure non-root runtimes can write runtime artifacts & frame caches
RUN mkdir -p /app/runs/_frames && chmod -R 777 /app/runs

ENV HOST=0.0.0.0
ENV PORT=3000
ENV PYTHON_BIN=/usr/local/bin/pixelrepro-python3
ENV PIXELREPRO_CONTAINER=1
ENV HOME=/tmp
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "src/server/index.ts"]
