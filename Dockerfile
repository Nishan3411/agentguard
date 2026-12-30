# Built and run once with Docker 29.5 on linux/arm64 (Colima), 30 December 2026.
# Base images are pinned by digest; update tag and digest together.

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS web
WORKDIR /web
ENV NEXT_TELEMETRY_DISABLED=1
COPY web/package.json web/package-lock.json ./
RUN npm ci --ignore-scripts
COPY web/ ./
RUN npm run build

FROM python:3.12.16-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2 AS deps
COPY requirements.lock /tmp/
RUN python -m venv /venv && /venv/bin/pip install --no-cache-dir --require-hashes -r /tmp/requirements.lock

FROM python:3.12.16-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin agentguard \
    && install -d -o agentguard -g agentguard -m 700 /data
WORKDIR /app
COPY --from=deps /venv /venv
COPY LICENSE ./
COPY policies/ policies/
COPY agentguard/ agentguard/
COPY --from=web /web/out web/out/
ENV PATH=/venv/bin:$PATH PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    AGENTGUARD_HOST=0.0.0.0 AGENTGUARD_PORT=7450 AGENTGUARD_DATA_DIR=/data
USER agentguard
VOLUME /data
EXPOSE 7450
# The first start trains the classifier, which takes a few seconds.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD ["python", "-m", "agentguard", "health"]
CMD ["python", "-m", "agentguard", "serve"]
