// Drives mixed traffic at a courselit-lite site for a while and prints
// latency and error counts. Pair with seed.mjs, whose summary it reads.
//
//   node load.mjs --url http://localhost:3000 --key <api key> \
//        --seed seed.json [--clients 3] [--seconds 90] [--uploads]
//
// Each client loops: public pages (home, catalogue, course pages), API reads
// of courses and lessons, and with --uploads a 1-4 MB upload through the
// same signed tus flow the browser uses.

import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";

const { values } = parseArgs({
    options: {
        url: { type: "string", default: "http://localhost:3000" },
        key: { type: "string" },
        domain: { type: "string", default: "main" },
        seed: { type: "string" },
        clients: { type: "string", default: "3" },
        seconds: { type: "string", default: "90" },
        uploads: { type: "boolean", default: false },
    },
});

const seed = values.seed
    ? JSON.parse(await readFile(values.seed, "utf8"))
    : { products: [] };
const apiHeaders = { "x-api-key": values.key, domain: values.domain };
const stats = new Map();

function record(kind, ms, ok) {
    const entry = stats.get(kind) || { times: [], errors: 0 };
    if (ok) entry.times.push(ms);
    else entry.errors++;
    stats.set(kind, entry);
}

async function timed(kind, fn) {
    const started = performance.now();
    try {
        const ok = await fn();
        record(kind, performance.now() - started, ok !== false);
    } catch {
        record(kind, performance.now() - started, false);
    }
}

async function get(path, headers = {}) {
    const response = await fetch(`${values.url}${path}`, { headers });
    await response.arrayBuffer();
    return response.ok;
}

async function upload() {
    const sig = await fetch(`${values.url}/api/media/presigned`, {
        method: "POST",
        headers: apiHeaders,
    }).then((r) => r.json());
    const body = randomBytes((1 + Math.floor(Math.random() * 4)) * 1024 * 1024);
    const meta = [
        ["fileName", "bench.bin"],
        ["mimeType", "application/octet-stream"],
        ["access", "private"],
    ]
        .map(([k, v]) => `${k} ${Buffer.from(v).toString("base64")}`)
        .join(",");
    const tus = {
        "Tus-Resumable": "1.0.0",
        "x-medialit-signature": sig.signature,
    };
    const created = await fetch(
        `${values.url}${sig.endpoint}/media/create/resumable`,
        {
            method: "POST",
            headers: {
                ...tus,
                "Upload-Length": String(body.length),
                "Upload-Metadata": meta,
            },
        },
    );
    if (created.status !== 201) return false;
    const patched = await fetch(
        `${values.url}${created.headers.get("location")}`,
        {
            method: "PATCH",
            headers: {
                ...tus,
                "Upload-Offset": "0",
                "Content-Type": "application/offset+octet-stream",
            },
            body,
        },
    );
    return patched.status === 204;
}

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const deadline = Date.now() + Number(values.seconds) * 1000;

async function client(id) {
    let step = id;
    while (Date.now() < deadline) {
        const product = seed.products.length ? pick(seed.products) : null;
        const roll = step++ % 10;
        if (roll < 2) await timed("page /", () => get("/"));
        else if (roll < 4)
            await timed("page /products", () => get("/products"));
        else if (roll < 7 && product)
            await timed("page /p/[course]", () => get(`/p/${product.pageId}`));
        else if (roll < 8)
            await timed("api products", () => get("/api/products", apiHeaders));
        else if (roll < 9 && product)
            await timed("api lessons", () =>
                get(`/api/products/${product.productId}/lessons`, apiHeaders),
            );
        else if (values.uploads) await timed("upload 1-4 MB", upload);
        else await timed("page /", () => get("/"));
    }
}

await Promise.all(
    Array.from({ length: Number(values.clients) }, (_, i) => client(i)),
);

const q = (sorted, p) =>
    sorted[Math.min(Math.floor(sorted.length * p), sorted.length - 1)] || 0;
const rows = [];
let total = 0;
let errors = 0;
for (const [kind, { times, errors: e }] of stats) {
    const sorted = times.sort((a, b) => a - b);
    total += times.length + e;
    errors += e;
    rows.push({
        request: kind,
        ok: times.length,
        errors: e,
        median_ms: Math.round(q(sorted, 0.5)),
        p95_ms: Math.round(q(sorted, 0.95)),
        max_ms: Math.round(sorted[sorted.length - 1] || 0),
    });
}
console.table(rows);
console.log(
    JSON.stringify({
        requests: total,
        errors,
        seconds: Number(values.seconds),
        rows,
    }),
);
