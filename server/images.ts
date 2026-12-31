// Where photos are kept. They have no public address: the browser gets them only through GET /api/images/:id, which
// checks the sign-in and the clinic first.
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export interface ImageStore {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Removes every image of one screening. */
  removeAll(prefix: string): Promise<void>;
}

export const screeningFolder = (clinicId: string, screeningId: string) => `${clinicId}/${screeningId}`;

export function diskStore(folder: string): ImageStore {
  const file = (key: string) => path.join(folder, key);
  return {
    async put(key, data) {
      await mkdir(path.dirname(file(key)), { recursive: true });
      await writeFile(`${file(key)}.part`, data); // a power cut leaves a .part file, never half a photo
      await rename(`${file(key)}.part`, file(key));
    },
    get: (key) => readFile(file(key)),
    removeAll: (prefix) => rm(file(prefix), { recursive: true, force: true }),
  };
}

export type S3Settings = { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };

export function s3Store({ endpoint, region, bucket, accessKeyId, secretAccessKey }: S3Settings): ImageStore {
  const client = new S3Client({ endpoint, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED" });
  return {
    async put(key, data) { await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: data })); },
    async get(key) {
      const { Body } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return Buffer.from(await Body!.transformToByteArray());
    },
    async removeAll(prefix) {
      const { Contents = [] } = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: `${prefix}/` }));
      if (Contents.length) await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: Contents.map(({ Key }) => ({ Key })) } }));
    },
  };
}

/** The type is read from the file itself: the name and the header can say anything. */
export function imageType(data: Buffer): "image/jpeg" | "image/png" | "image/webp" | null {
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}
