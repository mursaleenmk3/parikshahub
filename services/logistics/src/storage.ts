import "dotenv/config";

import {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";

export const bucket = process.env.S3_BUCKET!;

export const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY!,
    secretAccessKey: process.env.S3_SECRET_KEY!,
  },
});

export async function ensureBucket() {
  try {
    await s3.send(
      new HeadBucketCommand({ Bucket: bucket })
    );
  } catch (error: any) {
    if (error.$metadata?.httpStatusCode !== 404) {
      throw error;
    }

    await s3.send(
      new CreateBucketCommand({ Bucket: bucket })
    );
  }
}

export async function uploadPDF(
  objectKey: string,
  content: Buffer
) {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: objectKey,
      Body: content,
      ContentType: "application/pdf",
    })
  );

  return objectKey;
}