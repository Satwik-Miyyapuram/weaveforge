/**
 * Smoke test: upload/list/delete a tiny object on R2 hot tier.
 * Run from apps/web: node scripts/smoke-r2.mjs
 * Loads .env.local automatically.
 */
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { S3Client, PutObjectCommand, HeadObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { loadEnvFile } from "./lib/env-file.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
loadEnvFile(resolve(root, ".env.local"));

const accountId = process.env.R2_ACCOUNT_ID;
const accessKeyId = process.env.R2_ACCESS_KEY_ID;
const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
const bucket = process.env.R2_BUCKET;

if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
  console.error("Missing R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, or R2_BUCKET in .env.local");
  process.exit(1);
}

const key = `_smoke/${Date.now()}.txt`;
const client = new S3Client({
  region: "auto",
  endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId, secretAccessKey },
  forcePathStyle: true,
});

try {
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: "weaveforge-r2-smoke",
      ContentType: "text/plain",
    }),
  );
  await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  console.log("R2 smoke test OK:", bucket, "@" + accountId);
} catch (err) {
  console.error("R2 smoke test FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
}
