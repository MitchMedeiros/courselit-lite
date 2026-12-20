import {
    CopyObjectCommand,
    DeleteObjectsCommand,
    GetObjectCommand,
    PutObjectCommand,
    S3Client,
    type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl as getS3SignedUrl } from "@aws-sdk/s3-request-presigner";
import { getSignedUrl as getCloudFrontSignedUrl } from "@aws-sdk/cloudfront-signer";
import { config, PathKey } from "./config";

const CACHE_CONTROL = "public, max-age=300";

/**
 * Client settings shared by this package and the tus store. With no
 * CLOUD_KEY the SDK's default chain is used, so an EC2 instance role works
 * without static keys.
 */
/** True for S3-compatible storage other than AWS, which needs its endpoint. */
function isCustomEndpoint(endpoint: string): boolean {
    if (!endpoint) return false;
    try {
        const host = new URL(endpoint).hostname;
        return host !== "amazonaws.com" && !host.endsWith(".amazonaws.com");
    } catch {
        return false;
    }
}

export function s3ClientConfig(): S3ClientConfig {
    const result: S3ClientConfig = { region: config.region };
    if (config.key && config.secret) {
        result.credentials = {
            accessKeyId: config.key,
            secretAccessKey: config.secret,
        };
    }
    if (isCustomEndpoint(config.endpoint)) {
        result.endpoint = config.endpoint;
        result.forcePathStyle = !config.endpoint.includes(config.bucket);
    }
    return result;
}

let client: S3Client | null = null;

export function s3(): S3Client {
    if (!client) {
        client = new S3Client(s3ClientConfig());
    }
    return client;
}

export function objectKey(
    path: (typeof PathKey)[keyof typeof PathKey],
    mediaId: string,
    fileName: string,
): string {
    return `${config.prefix}${path}/${mediaId}/${fileName}`;
}

export async function putObject(params: {
    bucket: string;
    key: string;
    body: Buffer;
    contentType: string;
}): Promise<void> {
    await s3().send(
        new PutObjectCommand({
            Bucket: params.bucket,
            Key: params.key,
            Body: params.body,
            ContentType: params.contentType,
            CacheControl: CACHE_CONTROL,
        }),
    );
}

export async function copyObject(params: {
    sourceBucket: string;
    sourceKey: string;
    bucket: string;
    key: string;
    contentType: string;
}): Promise<void> {
    await s3().send(
        new CopyObjectCommand({
            CopySource: `${params.sourceBucket}/${params.sourceKey
                .split("/")
                .map(encodeURIComponent)
                .join("/")}`,
            Bucket: params.bucket,
            Key: params.key,
            ContentType: params.contentType,
            CacheControl: CACHE_CONTROL,
            MetadataDirective: "REPLACE",
        }),
    );
}

export async function deleteObjects(bucket: string, keys: string[]) {
    if (!keys.length) return;
    await s3().send(
        new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
        }),
    );
}

export async function getObjectBuffer(
    bucket: string,
    key: string,
): Promise<Buffer> {
    const response = await s3().send(
        new GetObjectCommand({ Bucket: bucket, Key: key }),
    );
    const bytes = await response.Body!.transformToByteArray();
    return Buffer.from(bytes);
}

/** A time-limited URL for an object in the private bucket. */
export async function privateUrl(key: string): Promise<string> {
    if (config.privateViaCloudFront && config.cdnEndpoint) {
        return getCloudFrontSignedUrl({
            url: `${config.cdnEndpoint}/${key}`,
            keyPairId: config.cloudFrontKeyPairId,
            privateKey: config.cloudFrontPrivateKey,
            dateLessThan: new Date(
                Date.now() + config.signedUrlSeconds * 1000,
            ).toISOString(),
        });
    }
    return getS3SignedUrl(
        s3(),
        new GetObjectCommand({ Bucket: config.bucket, Key: key }),
        { expiresIn: config.signedUrlSeconds },
    );
}

/** The permanent URL of an object in the public bucket. */
export function publicUrl(key: string): string {
    const base =
        config.cdnEndpoint ||
        config.publicEndpoint.replace(/\/$/, "") ||
        publicBucketUrl();
    return `${base}/${key}`;
}

function publicBucketUrl(): string {
    if (isCustomEndpoint(config.endpoint)) {
        return `${config.endpoint.replace(/\/$/, "")}/${config.publicBucket}`;
    }
    return `https://${config.publicBucket}.s3.${config.region}.amazonaws.com`;
}
