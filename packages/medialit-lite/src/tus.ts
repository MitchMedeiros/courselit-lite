import { Server, type ServerOptions } from "@tus/server";
import { S3Store } from "@tus/s3-store";
import { config, PathKey } from "./config";
import { deleteObjects, s3ClientConfig } from "./s3";
import {
    checkSignature,
    mainFileName,
    newMediaId,
    normalizeAccess,
    registerUpload,
    toResponse,
} from "./media";

export const SIGNATURE_HEADER = "x-medialit-signature";

/** Upload IDs are object keys with slashes, so URLs carry them encoded. */
function encodeUploadId(id: string): string {
    return Buffer.from(id).toString("base64url");
}

function parseKey(key: string): { mediaId: string; fileName: string } | null {
    const escaped = config.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(
        `^${escaped}${PathKey.PRIVATE}/([a-f0-9]{24})/(main(?:\\.[a-z0-9]+)?)$`,
    ).exec(key);
    return match ? { mediaId: match[1], fileName: match[2] } : null;
}

function decodeUploadId(segment: string): string | undefined {
    if (!/^[A-Za-z0-9_-]+$/.test(segment)) return undefined;
    const id = Buffer.from(segment, "base64url").toString("utf8");
    return parseKey(id) ? id : undefined;
}

const REJECTED = (status_code: number, body: string) => ({ status_code, body });

let server: Server | null = null;

function getServer(): Server {
    if (server) return server;

    const store = new S3Store({
        partSize: config.uploadPartBytes,
        minPartSize: config.uploadPartBytes,
        // One part in flight at a time keeps an upload to about one part
        // of memory.
        maxConcurrentPartUploads: 1,
        useTags: false,
        expirationPeriodInMilliseconds: config.signatureMinutes * 60 * 1000,
        s3ClientConfig: { ...s3ClientConfig(), bucket: config.bucket },
    });

    const options: Omit<ServerOptions, "locker"> & { datastore: S3Store } = {
        path: `${config.basePath}/media/create/resumable`,
        datastore: store,
        maxSize: config.maxUploadBytes,
        exposedHeaders: ["media"],
        namingFunction: (_req, metadata) =>
            `${config.prefix}${PathKey.PRIVATE}/${newMediaId()}/${mainFileName(
                metadata?.fileName || "file",
            )}`,
        // A relative Location works behind any proxy and on any tenant domain.
        generateUrl: (_req, { path, id }) => `${path}/${encodeUploadId(id)}`,
        getFileIdFromRequest: (_req, lastPath) =>
            lastPath ? decodeUploadId(lastPath) : undefined,
        onIncomingRequest: async (req) => {
            const valid = await checkSignature(
                req.headers.get(SIGNATURE_HEADER),
            );
            if (!valid) {
                throw REJECTED(401, "Invalid or expired upload signature");
            }
        },
        onUploadCreate: async (req, upload) => {
            if (upload.sizeIsDeferred || typeof upload.size !== "number") {
                throw REJECTED(400, "Upload-Length is required");
            }
            const signature = await checkSignature(
                req.headers.get(SIGNATURE_HEADER),
            );
            // The signature's group always wins over what the browser sends.
            const metadata = {
                ...(upload.metadata || {}),
                group: signature?.group || upload.metadata?.group || null,
            };
            return { metadata };
        },
        onUploadFinish: async (_req, upload) => {
            const target = parseKey(upload.id);
            if (!target) {
                throw REJECTED(500, "Invalid upload key");
            }
            const metadata = upload.metadata || {};
            try {
                const media = await registerUpload({
                    mediaId: target.mediaId,
                    fileName: target.fileName,
                    originalFileName: metadata.fileName || "file",
                    mimeType: metadata.mimeType || "application/octet-stream",
                    size: upload.size || 0,
                    access: normalizeAccess(metadata.access),
                    caption: metadata.caption || undefined,
                    group: metadata.group || undefined,
                });
                return {
                    headers: {
                        media: JSON.stringify(await toResponse(media)),
                    },
                };
            } finally {
                await deleteObjects(config.bucket, [
                    `${upload.id}.info`,
                    `${upload.id}.part`,
                ]).catch(() => undefined);
            }
        },
    };
    // With no locker given, tus uses an in-memory one: right for one process.
    server = new Server(options as ServerOptions & { datastore: S3Store });
    return server;
}

/** Answers a tus request from the browser's upload hook. */
export function handleUploadRequest(request: Request): Promise<Response> {
    return getServer().handleWeb(request);
}

/** Removes unfinished uploads older than the signature's validity. */
export async function cleanupExpiredUploads(): Promise<number> {
    return getServer().cleanUpExpiredUploads();
}
