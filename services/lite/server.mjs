// courselit-lite launcher: runs the CourseLit queue and the web app in one
// Node process, so the stack carries one V8 runtime instead of two.
//
// The queue starts first, on an internal port, then the Next.js standalone
// server takes over PORT. Set LITE_QUEUE=off to run the web app alone, for
// example when the queue runs in its own container. See FORK.md.

import { createRequire } from "module";
import { pathToFileURL } from "url";

const require = createRequire(import.meta.url);

const webPort = process.env.PORT || "3000";
const queueMode = process.env.LITE_QUEUE || "inprocess";
const queuePort = process.env.LITE_QUEUE_PORT || "4000";
const queueEntry =
    process.env.LITE_QUEUE_ENTRY || "/queue/apps/queue/dist/index.js";
const webEntry = process.env.LITE_WEB_ENTRY || "/app/apps/web/server.js";

/**
 * The queue exits the process when its first database connection fails,
 * which in one process would take the web app down too. So wait until
 * MongoDB answers, as on a first boot while it sets up its root user.
 */
async function waitForDatabase() {
    const uri = process.env.DB_CONNECTION_STRING;
    if (!uri) return;
    const { MongoClient } = createRequire(queueEntry)("mongodb");
    const deadline = Date.now() + 120_000;
    for (;;) {
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
        try {
            await client.db().command({ ping: 1 });
            return;
        } catch (err) {
            if (Date.now() > deadline) throw err;
            console.log(`Waiting for MongoDB: ${err.message}`);
            await new Promise((resolve) => setTimeout(resolve, 2000));
        } finally {
            await client.close().catch(() => undefined);
        }
    }
}

if (queueMode === "inprocess") {
    await waitForDatabase();

    // Server-side calls reach the queue over loopback. The browser's live
    // notifications use the web app's /api/lite-queue/sse route instead.
    process.env.QUEUE_SERVER_INTERNAL ||= `http://127.0.0.1:${queuePort}`;
    process.env.QUEUE_SERVER ||= "/api/lite-queue";
    process.env.LITE_QUEUE_UPSTREAM ||= process.env.QUEUE_SERVER_INTERNAL;
    // The queue's MongoDB log transport runs a worker thread of about 35 MB.
    process.env.QUEUE_LOGS ||= "stdout";

    // The queue reads PORT once, when its module runs.
    process.env.PORT = queuePort;
    await import(pathToFileURL(queueEntry).href);
    process.env.PORT = webPort;
}

require(webEntry);
