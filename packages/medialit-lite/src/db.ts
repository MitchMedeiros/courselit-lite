import mongoose from "mongoose";
import type { Access } from "./config";
import { config } from "./config";

export interface MediaRecord {
    mediaId: string;
    group?: string;
    /** `main.<ext>`, the object's file name inside its folder. */
    fileName: string;
    originalFileName: string;
    mimeType: string;
    size: number;
    accessControl: Access;
    caption?: string;
    temp: boolean;
    thumbnailGenerated: boolean;
    createdAt: Date;
    updatedAt: Date;
}

export interface SignatureRecord {
    signature: string;
    group?: string;
    expiresAt: Date;
}

export interface SettingsRecord {
    _id: string;
    [key: string]: unknown;
}

// The web app shares one mongoose connection; this package reuses it, and
// opens it itself only when called before the app has connected.
async function database() {
    const connection = mongoose.connection;
    if (connection.readyState === 0) {
        await mongoose.connect(config.dbConnectionString, {
            serverSelectionTimeoutMS: 5000,
        });
    } else if (connection.readyState !== 1) {
        await connection.asPromise();
    }
    return connection.db!;
}

let indexesReady: Promise<void> | null = null;

async function ensureIndexes() {
    const db = await database();
    await Promise.all([
        db
            .collection("medialite_media")
            .createIndex({ mediaId: 1 }, { unique: true }),
        db.collection("medialite_media").createIndex({ temp: 1, createdAt: 1 }),
        db
            .collection("medialite_media")
            .createIndex({ group: 1, createdAt: -1 }),
        db
            .collection("medialite_signatures")
            .createIndex({ signature: 1 }, { unique: true }),
        db
            .collection("medialite_signatures")
            .createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    ]);
}

async function collection<T extends object>(
    name: string,
): Promise<mongoose.mongo.Collection<T>> {
    const db = await database();
    if (!indexesReady) {
        indexesReady = ensureIndexes().catch((err) => {
            indexesReady = null;
            throw err;
        });
    }
    await indexesReady;
    return db.collection<T>(name);
}

export const mediaCollection = () => collection<MediaRecord>("medialite_media");

export const signatureCollection = () =>
    collection<SignatureRecord>("medialite_signatures");

export const settingsCollection = () =>
    collection<SettingsRecord>("medialite_settings");
