// courselit-lite: passes the browser's live-notification stream through to
// the queue, which runs inside this process on an internal port (see
// services/lite/server.mjs). Fork-owned file; see FORK.md.
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const OPENING = new TextEncoder().encode(": connected\n\n");

export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ userId: string }> },
) {
    const upstream = process.env.LITE_QUEUE_UPSTREAM;
    if (!upstream) {
        return new Response(null, { status: 404 });
    }

    const { userId } = await params;
    try {
        const response = await fetch(
            `${upstream}/sse/${encodeURIComponent(userId)}`,
            { signal: request.signal, cache: "no-store" },
        );
        if (!response.ok || !response.body) {
            return new Response(null, { status: response.status || 502 });
        }
        // An opening comment makes the server send the headers at once;
        // the queue's stream itself stays silent until a notification.
        const reader = response.body.getReader();
        let opened = false;
        const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
                if (!opened) {
                    opened = true;
                    controller.enqueue(OPENING);
                    return;
                }
                try {
                    const { done, value } = await reader.read();
                    if (done) controller.close();
                    else controller.enqueue(value);
                } catch {
                    controller.close();
                }
            },
            cancel() {
                reader.cancel().catch(() => undefined);
            },
        });
        return new Response(body, {
            status: 200,
            headers: {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
                "X-Accel-Buffering": "no",
            },
        });
    } catch {
        return new Response(null, { status: 502 });
    }
}
