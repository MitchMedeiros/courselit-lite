// A drop-in for the `medialit` SDK (v0.2.0) that does the work in-process,
// against S3 and the app's own MongoDB, instead of calling a MediaLit server.
// apps/web aliases `medialit` to this package, so CourseLit's own files are
// unchanged. See FORK.md.

import { Readable } from "stream";
import { readFile } from "fs/promises";
import { config, type Access } from "./config";
import * as media from "./media";
import { cleanupExpiredUploads } from "./tus";

export { handleUploadRequest, SIGNATURE_HEADER } from "./tus";
export { cleanupTempMedia, MediaNotFoundError } from "./media";
export type { MediaResponse } from "./media";

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
let cleanupTimer: NodeJS.Timeout | null = null;

/** Hourly removal of unsealed and abandoned uploads, started on first use. */
function startCleanup() {
    if (cleanupTimer || process.env.NODE_ENV === "test") return;
    cleanupTimer = setInterval(() => {
        Promise.allSettled([
            media.cleanupTempMedia(),
            cleanupExpiredUploads(),
        ]).catch(() => undefined);
    }, CLEANUP_INTERVAL_MS);
    cleanupTimer.unref();
}

export interface MediaLitConfig {
    apiKey?: string;
    endpoint?: string;
}

export interface UploadOptions {
    access?: Access;
    caption?: string;
    group?: string;
}

async function toBuffer(file: string | Buffer | Readable): Promise<Buffer> {
    if (typeof file === "string") return readFile(file);
    if (Buffer.isBuffer(file)) return file;
    if (file instanceof Readable) {
        const chunks: Buffer[] = [];
        for await (const chunk of file) chunks.push(Buffer.from(chunk));
        return Buffer.concat(chunks);
    }
    throw new Error(
        "Invalid file input. Must be a file path, Buffer, or Readable stream",
    );
}

export class MediaLit {
    /** No key is needed in-process; kept for SDK compatibility. */
    apiKey: string;
    /**
     * Where the browser sends tus uploads. CourseLit hands this to the
     * browser, so it is the app's own path, not a separate server.
     */
    endpoint: string;

    constructor(options: MediaLitConfig = {}) {
        this.apiKey = options.apiKey || "";
        this.endpoint = config.basePath;
        startCleanup();
    }

    async upload(
        file: string | Buffer | Readable,
        options: UploadOptions = {},
    ): Promise<media.MediaResponse> {
        const body = await toBuffer(file);
        const name =
            typeof file === "string" ? file.split("/").pop() || "file" : "file";
        return media.uploadBuffer({
            body,
            originalFileName: name,
            mimeType: "application/octet-stream",
            access: media.normalizeAccess(options.access),
            caption: options.caption,
            group: options.group,
        });
    }

    async delete(mediaId: string): Promise<void> {
        try {
            await media.deleteMedia(mediaId);
        } catch (err) {
            // MediaLit treats deleting missing media as done.
            if (!(err instanceof media.MediaNotFoundError)) throw err;
        }
    }

    seal(mediaId: string): Promise<media.MediaResponse> {
        return media.sealMedia(mediaId);
    }

    get(mediaId: string): Promise<media.MediaResponse> {
        return media.getMedia(mediaId);
    }

    list(
        page = 1,
        limit = 10,
        filters: { access?: Access; group?: string } = {},
    ): Promise<media.MediaResponse[]> {
        return media.listMedia({ page, limit, ...filters });
    }

    getSignature(options: { group?: string } = {}): Promise<string> {
        return media.createSignature(options.group);
    }

    getCount(): Promise<number> {
        return media.countMedia();
    }

    getStats(): Promise<{ storage: number; maxStorage: number }> {
        return media.mediaStats();
    }

    getSettings(): Promise<Record<string, unknown>> {
        return media.getSettings();
    }

    updateSettings(settings: Record<string, unknown>): Promise<void> {
        return media.updateSettings(settings);
    }
}

export default MediaLit;
