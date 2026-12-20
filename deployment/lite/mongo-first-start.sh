#!/usr/bin/env bash
# First start of the local MongoDB (the local-db profile).
#
# On an empty volume the mongo image creates the root user with mongosh,
# which needs more memory than the 224 MB limit mongod runs under. So this
# starts MongoDB once with a higher limit, waits for the user to exist, then
# recreates it with the normal limit. The data volume is kept. Run it again
# after wiping the volume; it does nothing harmful on a database that is
# already set up. Restores and bulk imports need the higher limit too:
#
#   MONGO_MEM_LIMIT=640m docker compose --profile local-db up -d mongo

set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
COMPOSE=(docker compose --profile local-db "$@")

MONGO_MEM_LIMIT=640m "${COMPOSE[@]}" up -d mongo
network=$(docker inspect --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$("${COMPOSE[@]}" ps -q mongo)")
user="${MONGO_ROOT_USERNAME:-root}"
password="${MONGO_ROOT_PASSWORD:-$(sed -n 's/^MONGO_ROOT_PASSWORD=//p' .env 2>/dev/null)}"

echo "waiting for MongoDB to finish setting up"
for _ in $(seq 1 60); do
    if docker run --rm --network "$network" mongo:8.0 mongosh --quiet \
        "mongodb://$user:$password@mongo/admin" --eval 'db.runCommand({ ping: 1 }).ok' >/dev/null 2>&1; then
        "${COMPOSE[@]}" up -d mongo
        echo "MongoDB is ready"
        exit 0
    fi
    sleep 3
done
echo "MongoDB did not become ready; see: docker compose logs mongo" >&2
exit 1
