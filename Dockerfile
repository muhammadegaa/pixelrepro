# PixelRepro Production Container (ready for Nebius AI Cloud VM / Kubernetes / Container hosting)
FROM mcr.microsoft.com/playwright/python:v1.52.0-noble

RUN apt-get update && apt-get install -y --no-install-recommends curl ffmpeg git ca-certificates \
  && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
  && apt-get install -y --no-install-recommends nodejs \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY . .

# Ensure non-root runtimes (e.g. Hugging Face Spaces UID 1000) can write runtime artifacts & frame caches
RUN mkdir -p /app/runs/_frames && chmod -R 777 /app/runs

ENV HOST=0.0.0.0
ENV PORT=3000
ENV PYTHON_BIN=/usr/bin/python3
ENV HOME=/tmp
EXPOSE 3000

CMD ["node", "src/server/index.ts"]
