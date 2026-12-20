// Settings are read on each call rather than at import, so tests and the
// Next.js build (which imports server code without a runtime environment)
// never see stale or missing values.
//
// Variable names match MediaLit's, so an existing MediaLit configuration
// (buckets, PATH_PREFIX, CloudFront signing) carries over unchanged.

const env = (name: string): string => process.env[name] || "";

const num = (name: string, fallback: number): number => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const config = {
    get endpoint() {
        return env("CLOUD_ENDPOINT");
    },
    get publicEndpoint() {
        return env("CLOUD_ENDPOINT_PUBLIC");
    },
    get region() {
        return env("CLOUD_REGION") || "us-east-1";
    },
    get key() {
        return env("CLOUD_KEY");
    },
    get secret() {
        return env("CLOUD_SECRET");
    },
    get bucket() {
        return env("CLOUD_BUCKET_NAME");
    },
    /** Falls back to the private bucket, with public files under `p/`. */
    get publicBucket() {
        return env("CLOUD_PUBLIC_BUCKET_NAME") || env("CLOUD_BUCKET_NAME");
    },
    get prefix() {
        const value = env("PATH_PREFIX").replace(/^\/+|\/+$/g, "");
        return value ? `${value}/` : "";
    },
    get cdnEndpoint() {
        return env("CDN_ENDPOINT").replace(/\/$/, "");
    },
    get privateViaCloudFront() {
        return env("ACCESS_PRIVATE_BUCKET_VIA_CLOUDFRONT") === "true";
    },
    get cloudFrontKeyPairId() {
        return env("CLOUDFRONT_KEY_PAIR_ID");
    },
    get cloudFrontPrivateKey() {
        return env("CLOUDFRONT_PRIVATE_KEY").replace(/\\n/g, "\n");
    },
    /** How long a signed URL for a private or unsealed file stays valid. */
    get signedUrlSeconds() {
        return num("CDN_MAX_AGE", 60 * 60);
    },
    get signatureMinutes() {
        return num("SIGNATURE_VALIDITY_MINUTES", 60);
    },
    get tempMediaHours() {
        return num("TEMP_MEDIA_EXPIRATION_HOURS", 24);
    },
    get maxUploadBytes() {
        return num("MAX_UPLOAD_SIZE", 2 * 1024 * 1024 * 1024);
    },
    /** Images above this size get no thumbnail, to bound memory use. */
    get maxThumbnailSourceBytes() {
        return num("MEDIALIT_LITE_MAX_THUMBNAIL_SOURCE", 25 * 1024 * 1024);
    },
    get uploadPartBytes() {
        return num("UPLOAD_PART_SIZE_BYTES", 8 * 1024 * 1024);
    },
    /** The path the browser uploads to. It is served by the web app itself. */
    get basePath() {
        return (env("MEDIALIT_LITE_BASE_PATH") || "/api/medialit-lite").replace(
            /\/$/,
            "",
        );
    },
    get dbConnectionString() {
        return env("DB_CONNECTION_STRING") || "mongodb://localhost:27017";
    },
};

export const PathKey = {
    PRIVATE: "i",
    PUBLIC: "p",
} as const;

export type Access = "public" | "private";
