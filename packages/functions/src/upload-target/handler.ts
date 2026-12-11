import { randomBytes } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { createS3Presign, createUploadTarget, type TargetDeps, type UploadTarget } from "./target";

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const deps: TargetDeps = {
  presign: createS3Presign(new S3Client({}), env("BUCKET_NAME")),
  now: () => new Date(),
  randomBytes: (n) => new Uint8Array(randomBytes(n)),
};

/** Direct Lambda resolver for Mutation.createUpload. */
export async function handler(event: unknown): Promise<UploadTarget> {
  const target = await createUploadTarget(event, deps);
  console.info({ msg: "created upload target", documentId: target.documentId });
  return target;
}
