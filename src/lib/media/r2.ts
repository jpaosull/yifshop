// Cloudflare R2 through its S3-compatible API. Any S3-compatible store works the same way with R2_ENDPOINT
// (AWS S3, Backblaze B2, MinIO); R2 is the one documented step by step (docs/deploy.md).
import "server-only";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { R2Config } from "./config";
import type { MediaStorage } from "./storage";

export function r2Storage(config: R2Config): MediaStorage {
  const client = new S3Client({
    region: "auto",
    endpoint: config.endpoint,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // R2 and MinIO address buckets by path; virtual-hosted style needs DNS per bucket.
    forcePathStyle: true,
  });
  return {
    name: "r2",
    async put(key, body, opts) {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: body,
          ContentType: opts.contentType,
          CacheControl: opts.cacheControl,
          ...(opts.contentDisposition ? { ContentDisposition: opts.contentDisposition } : {}),
          ContentLength: body.byteLength,
        }),
      );
    },
    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    },
    publicUrl: (key) => `${config.publicBase}/${key}`,
  };
}
