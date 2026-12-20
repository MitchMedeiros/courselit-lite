import { randomBytes } from "crypto";
import path from "path";
import { config, PathKey, type Access } from "./config";
import {
    mediaCollection,
    settingsCollection,
    signatureCollection,
    type MediaRecord,
} from "./db";
import {
    copyObject,
    deleteObjects,
    getObjectBuffer,
    objectKey,
    privateUrl,
    publicUrl,
    putObject,
} from "./s3";
import { canMakeThumbnail, makeThumbnail } from "./thumbnail";

/** The media shape MediaLit's API returns, limited to what CourseLit reads. */
export interface MediaResponse {
    mediaId: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    access: Access;
    file: string;
    thumbnail: string;
    caption?: string;
    group?: string;
}

export class MediaNotFoundError extends Error {
    constructor() {
        super("Media not found");
    }
}

export function newMediaId(): string {
    return randomBytes(12).toString("hex");
}

export function mainFileName(originalFileName: string): string {
    const ext = path
        .extname(originalFileName || "")
        .replace(".", "")
        .toLowerCase()
        .replace(/[^a-z0-9]/g, "");
    return ext ? `main.${ext}` : "main";
}

export function normalizeAccess(value: unknown): Access {
    return value === "public" ? "public" : "private";
}

const isPublicSealed = (media: MediaRecord) =>
    !media.temp && media.accessControl === "public";

/** Where each of a media's objects lives right now. */
function locations(media: MediaRecord) {
    const sealedPublic = isPublicSealed(media);
    return {
        main: {
            bucket: sealedPublic ? config.publicBucket : config.bucket,
            key: objectKey(
                sealedPublic ? PathKey.PUBLIC : PathKey.PRIVATE,
                media.mediaId,
                media.fileName,
            ),
        },
        thumb: {
            bucket: media.temp ? config.bucket : config.publicBucket,
            key: objectKey(
                media.temp ? PathKey.PRIVATE : PathKey.PUBLIC,
                media.mediaId,
                "thumb.webp",
            ),
        },
    };
}

export async function toResponse(media: MediaRecord): Promise<MediaResponse> {
    const where = locations(media);
    const file = isPublicSealed(media)
        ? publicUrl(where.main.key)
        : await privateUrl(where.main.key);
    let thumbnail = "";
    if (media.thumbnailGenerated) {
        thumbnail = media.temp
            ? await privateUrl(where.thumb.key)
            : publicUrl(where.thumb.key);
    }
    return {
        mediaId: media.mediaId,
        originalFileName: media.originalFileName,
        mimeType: media.mimeType,
        size: media.size,
        access: media.accessControl,
        file,
        thumbnail,
        caption: media.caption,
        group: media.group,
    };
}

async function findMedia(mediaId: string): Promise<MediaRecord> {
    const media = await (await mediaCollection()).findOne({ mediaId });
    if (!media) {
        throw new MediaNotFoundError();
    }
    return media;
}

export async function getMedia(mediaId: string): Promise<MediaResponse> {
    return toResponse(await findMedia(mediaId));
}

/**
 * Records a file that is already in the private bucket at its temp key, and
 * makes its thumbnail. Called when an upload finishes.
 */
export async function registerUpload(input: {
    mediaId: string;
    fileName: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    access: Access;
    caption?: string;
    group?: string;
}): Promise<MediaRecord> {
    const now = new Date();
    const media: MediaRecord = {
        ...input,
        accessControl: input.access,
        temp: true,
        thumbnailGenerated: false,
        createdAt: now,
        updatedAt: now,
    };
    delete (media as any).access;

    if (canMakeThumbnail(media.mimeType, media.size)) {
        try {
            const source = await getObjectBuffer(
                config.bucket,
                objectKey(PathKey.PRIVATE, media.mediaId, media.fileName),
            );
            const thumb = await makeThumbnail(source);
            await putObject({
                bucket: config.bucket,
                key: objectKey(PathKey.PRIVATE, media.mediaId, "thumb.webp"),
                body: thumb,
                contentType: "image/webp",
            });
            media.thumbnailGenerated = true;
        } catch {
            // A file sharp can't read still uploads, just without a preview.
        }
    }

    await (await mediaCollection()).insertOne(media);
    return media;
}

/**
 * Makes temp media permanent. Public files move to the public bucket under
 * `p/`; private ones stay where they are. Sealing twice is harmless.
 */
export async function sealMedia(mediaId: string): Promise<MediaResponse> {
    const media = await findMedia(mediaId);
    if (!media.temp) {
        return toResponse(media);
    }

    const before = locations(media);
    const sealed: MediaRecord = {
        ...media,
        temp: false,
        updatedAt: new Date(),
    };
    const after = locations(sealed);
    const moved: { bucket: string; key: string }[] = [];

    if (before.main.key !== after.main.key) {
        await copyObject({
            sourceBucket: before.main.bucket,
            sourceKey: before.main.key,
            bucket: after.main.bucket,
            key: after.main.key,
            contentType: media.mimeType,
        });
        moved.push(before.main);
    }
    if (media.thumbnailGenerated) {
        await copyObject({
            sourceBucket: before.thumb.bucket,
            sourceKey: before.thumb.key,
            bucket: after.thumb.bucket,
            key: after.thumb.key,
            contentType: "image/webp",
        });
        moved.push(before.thumb);
    }

    await (
        await mediaCollection()
    ).updateOne(
        { mediaId, temp: true },
        { $set: { temp: false, updatedAt: sealed.updatedAt } },
    );
    await deleteByBucket(moved);
    return toResponse(sealed);
}

async function deleteByBucket(objects: { bucket: string; key: string }[]) {
    const byBucket = new Map<string, string[]>();
    for (const { bucket, key } of objects) {
        byBucket.set(bucket, [...(byBucket.get(bucket) || []), key]);
    }
    await Promise.all(
        [...byBucket].map(([bucket, keys]) => deleteObjects(bucket, keys)),
    );
}

function allObjects(media: MediaRecord) {
    const keys: { bucket: string; key: string }[] = [];
    for (const pathKey of [PathKey.PRIVATE, PathKey.PUBLIC]) {
        const bucket =
            pathKey === PathKey.PUBLIC ? config.publicBucket : config.bucket;
        for (const file of [media.fileName, "thumb.webp"]) {
            keys.push({ bucket, key: objectKey(pathKey, media.mediaId, file) });
        }
    }
    return keys;
}

export async function deleteMedia(mediaId: string): Promise<void> {
    const media = await findMedia(mediaId);
    await deleteByBucket(allObjects(media));
    await (await mediaCollection()).deleteOne({ mediaId });
}

export async function listMedia(input: {
    page?: number;
    limit?: number;
    access?: string;
    group?: string;
}): Promise<MediaResponse[]> {
    const page = Math.max(1, Number(input.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(input.limit) || 10));
    const query: Record<string, unknown> = { temp: false };
    if (input.access) query.accessControl = normalizeAccess(input.access);
    if (input.group) query.group = input.group;
    const records = await (
        await mediaCollection()
    )
        .find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .toArray();
    return Promise.all(records.map(toResponse));
}

export async function countMedia(): Promise<number> {
    return (await mediaCollection()).countDocuments({ temp: false });
}

export async function mediaStats(): Promise<{
    storage: number;
    maxStorage: number;
}> {
    const [result] = await (
        await mediaCollection()
    )
        .aggregate<{
            storage: number;
        }>([
            { $match: { temp: false } },
            { $group: { _id: null, storage: { $sum: "$size" } } },
        ])
        .toArray();
    return {
        storage: result?.storage || 0,
        maxStorage: Number(process.env.MAX_STORAGE_ALLOWED) || 0,
    };
}

export async function createSignature(group?: string): Promise<string> {
    const signature = randomBytes(24).toString("base64url");
    await (
        await signatureCollection()
    ).insertOne({
        signature,
        ...(group ? { group } : {}),
        expiresAt: new Date(Date.now() + config.signatureMinutes * 60 * 1000),
    });
    return signature;
}

/** The signature's group, or null when it is unknown or expired. */
export async function checkSignature(
    signature: string | null | undefined,
): Promise<{ group?: string } | null> {
    if (!signature) return null;
    const record = await (
        await signatureCollection()
    ).findOne({ signature, expiresAt: { $gt: new Date() } });
    return record ? { group: record.group } : null;
}

export async function getSettings(): Promise<Record<string, unknown>> {
    const record = await (
        await settingsCollection()
    ).findOne({ _id: "settings" });
    if (!record) return {};
    const { _id, ...settings } = record;
    return settings;
}

export async function updateSettings(
    settings: Record<string, unknown>,
): Promise<void> {
    const { _id, ...rest } = settings as any;
    await (
        await settingsCollection()
    ).updateOne({ _id: "settings" }, { $set: rest }, { upsert: true });
}

/** Stores a file passed to the SDK's `upload`, as temp media. */
export async function uploadBuffer(input: {
    body: Buffer;
    originalFileName: string;
    mimeType: string;
    access: Access;
    caption?: string;
    group?: string;
}): Promise<MediaResponse> {
    const mediaId = newMediaId();
    const fileName = mainFileName(input.originalFileName);
    await putObject({
        bucket: config.bucket,
        key: objectKey(PathKey.PRIVATE, mediaId, fileName),
        body: input.body,
        contentType: input.mimeType,
    });
    const media = await registerUpload({
        mediaId,
        fileName,
        originalFileName: input.originalFileName,
        mimeType: input.mimeType,
        size: input.body.length,
        access: input.access,
        caption: input.caption,
        group: input.group,
    });
    return toResponse(media);
}

/**
 * Deletes temp media nobody sealed within TEMP_MEDIA_EXPIRATION_HOURS, as
 * MediaLit's worker does. Returns how many it removed.
 */
export async function cleanupTempMedia(): Promise<number> {
    const collection = await mediaCollection();
    const cutoff = new Date(Date.now() - config.tempMediaHours * 3600 * 1000);
    const stale = await collection
        .find({ temp: true, createdAt: { $lt: cutoff } })
        .limit(200)
        .toArray();
    for (const media of stale) {
        await deleteByBucket(allObjects(media));
        await collection.deleteOne({ mediaId: media.mediaId, temp: true });
    }
    return stale.length;
}
