// Contract test: drives the package the way CourseLit does (signature,
// browser tus upload, seal, get, list, delete) against a real S3 API and
// MongoDB. Run after building, with the variables in README.md set:
//
//   pnpm --filter medialit-lite build && pnpm --filter medialit-lite test
//
// It is skipped when CLOUD_BUCKET_NAME is not set.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
    MediaLit,
    handleUploadRequest,
    SIGNATURE_HEADER,
} from "../dist/index.js";

const skip = !process.env.CLOUD_BUCKET_NAME;
const origin = "http://localhost";
const meta = (fields) =>
    Object.entries(fields)
        .map(([k, v]) => `${k} ${Buffer.from(v).toString("base64")}`)
        .join(",");

async function tusUpload(client, body, fileName, mimeType, access, group) {
    const signature = await client.getSignature({ group });
    const base = `${origin}${client.endpoint}/media/create/resumable`;
    const headers = { "Tus-Resumable": "1.0.0", [SIGNATURE_HEADER]: signature };
    const created = await handleUploadRequest(
        new Request(base, {
            method: "POST",
            headers: {
                ...headers,
                "Upload-Length": String(body.length),
                "Upload-Metadata": meta({ fileName, mimeType, access }),
            },
        }),
    );
    assert.equal(created.status, 201);
    const location = created.headers.get("location");
    assert.ok(location.startsWith(client.endpoint), "Location is relative");
    const patched = await handleUploadRequest(
        new Request(`${origin}${location}`, {
            method: "PATCH",
            headers: {
                ...headers,
                "Upload-Offset": "0",
                "Content-Type": "application/offset+octet-stream",
            },
            body,
            duplex: "half",
        }),
    );
    assert.equal(patched.status, 204);
    return JSON.parse(patched.headers.get("media"));
}

after(() => mongoose.disconnect());

test(
    "upload, seal, read and delete like CourseLit does",
    { skip },
    async () => {
        const client = new MediaLit({ apiKey: "unused" });
        const body = Buffer.from("hello from courselit-lite");
        const media = await tusUpload(
            client,
            body,
            "notes.txt",
            "text/plain",
            "private",
            "school",
        );
        assert.equal(media.originalFileName, "notes.txt");
        assert.equal(media.access, "private");
        assert.equal(media.group, "school");

        const sealed = await client.seal(media.mediaId);
        const download = await fetch(sealed.file);
        assert.equal(
            Buffer.from(await download.arrayBuffer()).toString(),
            body.toString(),
        );

        const listed = await client.list(1, 10, { group: "school" });
        assert.ok(listed.some((m) => m.mediaId === media.mediaId));

        await client.delete(media.mediaId);
        await assert.rejects(client.get(media.mediaId), /Media not found/);
    },
);

test(
    "public media moves to its permanent public key when sealed",
    { skip },
    async () => {
        const client = new MediaLit();
        const media = await tusUpload(
            client,
            Buffer.from("x"),
            "a.txt",
            "text/plain",
            "public",
            "school",
        );
        assert.match(
            media.file,
            /X-Amz-Signature|Signature=/,
            "unsealed files are signed",
        );
        const sealed = await client.seal(media.mediaId);
        assert.match(sealed.file, /\/p\/[a-f0-9]{24}\/main\.txt$/);
        await client.delete(media.mediaId);
    },
);

test("uploads without a valid signature are refused", { skip }, async () => {
    const response = await handleUploadRequest(
        new Request(`${origin}/api/medialit-lite/media/create/resumable`, {
            method: "POST",
            headers: {
                "Tus-Resumable": "1.0.0",
                [SIGNATURE_HEADER]: "forged",
                "Upload-Length": "1",
            },
        }),
    );
    assert.equal(response.status, 401);
});
