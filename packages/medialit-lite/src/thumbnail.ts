import { config } from "./config";

const THUMBNAIL_TYPES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/avif",
    "image/tiff",
]);

export function canMakeThumbnail(mimeType: string, size: number): boolean {
    return (
        THUMBNAIL_TYPES.has(mimeType) && size <= config.maxThumbnailSourceBytes
    );
}

/**
 * A 16:9 WebP up to 480 px wide, like MediaLit's image thumbnails. sharp is
 * loaded only when needed and kept to one thread with its cache off, so an
 * upload adds a short spike rather than a resident cost.
 */
export async function makeThumbnail(source: Buffer): Promise<Buffer> {
    const sharp = (await import("sharp")).default;
    sharp.cache(false);
    sharp.concurrency(1);
    return sharp(source, { limitInputPixels: 40_000_000, animated: false })
        .rotate()
        .resize({
            width: 480,
            height: 270,
            fit: "cover",
            withoutEnlargement: true,
        })
        .webp({ quality: 75 })
        .toBuffer();
}
