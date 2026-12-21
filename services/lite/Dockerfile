# courselit-lite: one image that runs the web app and the queue in a single
# Node process (services/lite/server.mjs), with media stored in S3 by
# packages/medialit-lite. Build from the repository root:
#
#   docker build -f services/lite/Dockerfile -t courselit-lite .
#
# Install and build run on the build machine's own platform, as in
# services/app/Dockerfile; only the runtime stages are the target platform.

FROM --platform=$BUILDPLATFORM node:22-alpine AS builder
RUN apk add --no-cache libc6-compat && corepack enable pnpm
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch && rm -rf node_modules
COPY packages ./packages
COPY apps/web ./apps/web
COPY apps/queue ./apps/queue

RUN pnpm install --frozen-lockfile --offline
# The queue's tsup build runs out of memory at Node's default heap.
RUN NODE_OPTIONS=--max-old-space-size=4096 pnpm --filter "@courselit/web..." --filter "@courselit/queue..." run build

# sharp's binaries for the target platform, as in services/app/Dockerfile.
ARG TARGETARCH
RUN version=$(sed -n 's/^ *sharp@\([0-9][0-9.]*\):.*/\1/p' pnpm-lock.yaml | head -n 1) \
    && test -n "$version" \
    && mkdir -p /target-sharp && cd /target-sharp \
    && printf '{"dependencies":{"sharp":"%s"}}' "$version" > package.json \
    && npm install --omit=dev --ignore-scripts --no-audit --no-fund \
        --os=linux --libc=musl \
        --cpu=$([ "$TARGETARCH" = amd64 ] && echo x64 || echo "$TARGETARCH")

# The queue's production dependencies, installed for the target platform.
FROM node:22-alpine AS queue
RUN corepack enable pnpm
WORKDIR /queue
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --from=builder /app/packages/tsconfig ./packages/tsconfig
COPY --from=builder /app/packages/common-models ./packages/common-models
COPY --from=builder /app/packages/common-logic ./packages/common-logic
COPY --from=builder /app/packages/orm-models ./packages/orm-models
COPY --from=builder /app/packages/email-editor ./packages/email-editor
COPY --from=builder /app/packages/page-models ./packages/page-models
COPY --from=builder /app/packages/utils ./packages/utils
COPY --from=builder /app/apps/queue/package.json ./apps/queue/package.json
COPY --from=builder /app/apps/queue/dist ./apps/queue/dist
RUN pnpm install --prod --frozen-lockfile --ignore-scripts --filter "@courselit/queue..."

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/public ./apps/web/public
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/next.config.js ./apps/web
COPY --from=builder --chown=nextjs:nodejs /app/apps/web/next.config.js ./
COPY --from=builder /target-sharp/node_modules/@img /tmp/target-img
RUN for dir in $(find node_modules -type d -path '*/node_modules/sharp'); do \
        mkdir -p "$dir/../@img"; \
        for pkg in /tmp/target-img/sharp-*linuxmusl-*; do \
            [ -e "$dir/../@img/${pkg##*/}" ] || cp -R "$pkg" "$dir/../@img/"; \
        done; \
    done \
    && rm -rf /tmp/target-img

COPY --from=queue --chown=nextjs:nodejs /queue /queue
COPY --chown=nextjs:nodejs services/lite/server.mjs /app/lite-server.mjs

USER nextjs

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/healthy" || exit 1

CMD ["node", "/app/lite-server.mjs"]
