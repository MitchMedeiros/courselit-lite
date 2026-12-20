# Running courselit-lite

Three containers instead of seven: the app (web, queue and media in one Node
process), MongoDB and Redis. Media goes straight to S3; there is no MediaLit
API, worker or Postgres.

## Start

```sh
cd deployment/lite
cp .env.example .env          # fill it in
./mongo-first-start.sh        # only with the local database, once
docker compose --profile local-db up -d
```

Without `--profile local-db`, nothing starts MongoDB here: point
`DB_CONNECTION_STRING` at MongoDB on its own instance instead.

`mongo-first-start.sh` exists because the mongo image creates its root user
with `mongosh`, which needs more memory than mongod's own 224 MB limit. Under
that limit the setup is killed and the user never exists. The script starts
MongoDB once at 640 MB, waits for the user, then restarts it at 224 MB. Use
the higher limit for restores and bulk imports too:

```sh
MONGO_MEM_LIMIT=640m docker compose --profile local-db up -d mongo
```

CourseLit calls itself at the address each request came in on (its proxy
fetches `/verify-domain` from the request's own host), so the published port
and the port the site is reached on have to line up, as they do behind a
reverse proxy that passes `Host` through.

The image builds from the repository root:

```sh
docker build -f services/lite/Dockerfile -t courselit-lite .
docker buildx build --platform linux/arm64 -f services/lite/Dockerfile -t courselit-lite .
```

## Memory

Measured on December 20, 2026 with `bench/bench.sh`: x86_64 sandbox, 4 cores,
memory figures from `docker stats`. The site held 12 courses of 20 text
lessons each and 1,500 students (6 MB of data), all created through
CourseLit's own API. Load was mixed for 90-120 seconds: home, catalogue and
course pages, API reads of courses and lessons, and a 1-4 MB upload through
the browser's upload flow in one request of every ten.

| Setup                                                           | App        | MongoDB    | Redis | Total idle | Total peak | Errors     |
| --------------------------------------------------------------- | ---------- | ---------- | ----- | ---------- | ---------- | ---------- |
| 3 clients, app heap 200 MB                                      | 225-272 MB | 158-160 MB | 7 MB  | 390 MB     | 439 MB     | 0 of 1,387 |
| 6 clients, app heap 200 MB, limit 320 MB                        | 224-286 MB | 161-163 MB | 8 MB  | 392 MB     | 456 MB     | 0 of 1,433 |
| MongoDB on its own instance (app and Redis from the runs above) | 224-286 MB | 0          | 8 MB  | 232 MB     | 294 MB     |            |

For comparison, the tuned stock stack in art-in-sync-academy measured 506-601
MB idle and 788 MB at peak across seven containers, on an Apple Silicon Mac
with an empty database, so the two are not measured identically.

What each saving cost:

- **MediaLit replaced by `packages/medialit-lite` (about 215 MB):** no HLS
  video, posters, captions or WebP copies; videos play as uploaded. CourseLit
  never stored those. The app with media in-process used 157-209 MB, about
  the same as without.
- **Queue inside the app's process:** one Node runtime instead of two. On its
  own this saved less than estimated: the two together needed a 256 MB heap
  (263-328 MB of memory). At a 200 MB heap the process ran out of memory and
  restarted, so the next item is what made the shared process pay off.
- **Queue extras loaded only when used (about 75 MB):** jsdom (about 40 MB)
  loads on the first click-tracked sequence email, and OpenTelemetry only
  with PostHog logging on. Queue logs go to stdout instead of a
  `queue_logs` collection, which nothing in CourseLit reads; that removes a
  35 MB logging thread. Cost: queue logs live in `docker logs` (or
  CloudWatch) instead of MongoDB.
- **MongoDB cache at 64 MB:** settled at 158-163 MB here. The earlier tests
  with up to 400 MB of data stayed within 224 MB with no errors. Cost: reads
  outside the cache go to disk, and first starts and restores need more
  memory, as above.

Not measured: real course content, video uploads of hundreds of MB, many
people signed in at once, and arm64. Latency in the sandbox was a median of
110-190 ms for pages; a t4g has far less CPU, so expect it to be slower.

## Benchmark

```sh
pnpm install
pnpm --filter "@courselit/web..." --filter "@courselit/queue..." build
moto_server -H 0.0.0.0 -p 5000 &      # or any S3 API the containers can reach
deployment/lite/bench/bench.sh        # --split puts the queue in its own container
```

It runs the local build in a `node:22-bookworm-slim` container, so it needs
no image build, and prints per-container memory, request latency, OOM kills
and restarts. `APP_HEAP_MB`, `APP_MEM_LIMIT`, `MONGO_MEM_LIMIT`,
`BENCH_CLIENTS`, `BENCH_SECONDS`, `BENCH_COURSES`, `BENCH_LESSONS` and
`BENCH_USERS` change the run.
