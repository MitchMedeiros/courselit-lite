#!/usr/bin/env bash
# Measures the courselit-lite stack: starts it with the local-db profile,
# fills it with made-up courses and students, samples memory at idle and
# under mixed load (pages, API reads, uploads), and reports per container.
#
# Build first (pnpm install, then pnpm --filter "@courselit/web..."
# --filter "@courselit/queue..." build) and have an S3 API reachable from
# containers, for example moto_server -H 0.0.0.0 -p 5000 on the host.
#
#   deployment/lite/bench/bench.sh [--split] [--image]
#
#   --split   queue in its own container, for comparison
#   --image   use the built courselit-lite image instead of the local build
#
# Environment: BENCH_S3_ENDPOINT (http://host.docker.internal:5000),
# BENCH_CLIENTS (3), BENCH_SECONDS (120), BENCH_IDLE (30), BENCH_COURSES (12),
# BENCH_LESSONS (20), BENCH_USERS (1500), APP_HEAP_MB, APP_MEM_LIMIT,
# MONGO_MEM_LIMIT.

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="$DIR/bench/out"
mkdir -p "$OUT"

FILES=(-f "$DIR/docker-compose.yml")
LABEL=lite
USE_IMAGE=0
for arg in "$@"; do
    case "$arg" in
        --split) SPLIT=1 ;;
        --image) USE_IMAGE=1 ;;
        *) echo "unknown option $arg"; exit 2 ;;
    esac
done
if [ "$USE_IMAGE" = 0 ]; then FILES+=(-f "$DIR/docker-compose.bench.yml"); fi
if [ "${SPLIT:-0}" = 1 ]; then FILES+=(-f "$DIR/docker-compose.bench-split.yml"); LABEL=split; fi

S3="${BENCH_S3_ENDPOINT:-http://host.docker.internal:5000}"
S3_FROM_HOST="${S3/host.docker.internal/localhost}"
MONGO_PASSWORD="bench-$(openssl rand -hex 8)"
cat > "$DIR/bench/.bench.env" <<ENV
SUPER_ADMIN_EMAIL=admin@example.com
AUTH_SECRET=$(openssl rand -hex 24)
COURSELIT_JWT_SECRET=$(openssl rand -hex 24)
DB_CONNECTION_STRING=mongodb://root:$MONGO_PASSWORD@mongo/courselit?authSource=admin
DB_TRANSACTIONS=false
CACHE_DIR=/tmp
CLOUD_ENDPOINT=$S3
CLOUD_REGION=us-east-1
CLOUD_KEY=bench
CLOUD_SECRET=bench
CLOUD_BUCKET_NAME=bench-private
CLOUD_PUBLIC_BUCKET_NAME=bench-public
PATH_PREFIX=bench
ENV
for bucket in bench-private bench-public; do
    curl -s -o /dev/null -X PUT "$S3_FROM_HOST/$bucket" || true
done

export MONGO_ROOT_PASSWORD="$MONGO_PASSWORD"
# CourseLit fetches its own /verify-domain at the Host it was called on, so
# the host port must match the container port.
export APP_BIND=127.0.0.1 APP_PORT=3000
COMPOSE=(docker compose "${FILES[@]}" --env-file "$DIR/bench/.bench.env" --profile local-db -p "lite-bench-$LABEL")
URL="http://localhost:$APP_PORT"

cleanup() {
    if [ "${BENCH_KEEP:-0}" = 1 ]; then return; fi
    local status=$?
    if [ "$status" != 0 ]; then
        echo "failed; last app logs:"
        "${COMPOSE[@]}" logs --tail 40 app 2>&1 | grep -v tiptap || true
    fi
    echo "stopping stack"
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -f "$DIR/bench/.bench.env"
}
trap cleanup EXIT

echo "starting stack ($LABEL)"
"$DIR/mongo-first-start.sh" "${FILES[@]}" --env-file "$DIR/bench/.bench.env" -p "lite-bench-$LABEL" >/dev/null 2>&1
"${COMPOSE[@]}" up -d >/dev/null 2>&1
for _ in $(seq 1 60); do
    curl -s -o /dev/null "$URL/healthy" && curl -s -o /dev/null "$URL/" && break
    sleep 2
done

# mongosh runs in a container of its own, so it never counts against
# MongoDB's memory limit.
mongo() {
    docker run --rm --network "lite-bench-${LABEL}_default" mongo:8.0 mongosh --quiet \
        "mongodb://root:$MONGO_PASSWORD@mongo/courselit?authSource=admin" --eval "$1"
}
KEY="bench-$(openssl rand -hex 8)"
# The first page load creates the school; MongoDB restarts once while it
# sets up its root user, so retry until both are ready.
for _ in $(seq 1 30); do
    curl -s -o /dev/null "$URL/" || true
    if mongo "const d = db.domains.findOne(); if (!d) quit(1); db.apikeys.insertOne({ domain: d._id, keyId: 'bench', name: 'bench', key: '$KEY' }); print(d.name)" >/dev/null 2>&1; then
        break
    fi
    sleep 2
done

echo "seeding"
node "$DIR/bench/seed.mjs" --url "$URL" --key "$KEY" --owner admin@example.com \
    --courses "${BENCH_COURSES:-12}" --lessons "${BENCH_LESSONS:-20}" \
    --users "${BENCH_USERS:-1500}" > "$OUT/seed.json"
mongo "printjson({ dataMB: Math.round(db.stats().dataSize / 1048576 * 10) / 10, lessons: db.lessons.countDocuments(), users: db.users.countDocuments() })" > "$OUT/db-$LABEL.txt"
cat "$OUT/db-$LABEL.txt"

sample() {
    local phase="$1" seconds="$2" end=$((SECONDS + $2))
    while [ $SECONDS -lt $end ]; do
        docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}' $("${COMPOSE[@]}" ps -q) | sed "s/^/$phase\t/"
        sleep 1
    done
}

IDLE="${BENCH_IDLE:-30}"
LOAD="${BENCH_SECONDS:-120}"
echo "sampling idle for ${IDLE}s"
sample idle "$IDLE" > "$OUT/stats-$LABEL.tsv"

echo "driving ${BENCH_CLIENTS:-3} clients for ${LOAD}s"
node "$DIR/bench/load.mjs" --url "$URL" --key "$KEY" --seed "$OUT/seed.json" \
    --clients "${BENCH_CLIENTS:-3}" --seconds "$LOAD" --uploads > "$OUT/load-$LABEL.txt" &
LOAD_PID=$!
sample load "$LOAD" >> "$OUT/stats-$LABEL.tsv"
wait "$LOAD_PID" || true
sample after 10 >> "$OUT/stats-$LABEL.tsv"

python3 "$DIR/bench/report.py" "$OUT/stats-$LABEL.tsv"
head -n -1 "$OUT/load-$LABEL.txt"

echo
echo "exit codes, OOM kills and restarts"
for cid in $("${COMPOSE[@]}" ps -aq); do
    docker inspect --format '  {{.Name}}: running={{.State.Running}} oom_killed={{.State.OOMKilled}} exit={{.State.ExitCode}} restarts={{.RestartCount}}' "$cid"
done
