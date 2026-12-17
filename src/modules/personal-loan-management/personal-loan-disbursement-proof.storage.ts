import { randomUUID } from "node:crypto";
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const imageTypes = {
  "image/jpeg": { extensions: ["jpg", "jpeg"] },
  "image/png": { extensions: ["png"] },
  "image/webp": { extensions: ["webp"] },
} as const;

type ProofImageType = keyof typeof imageTypes;

interface StorageConfig {
  bucket: string;
  prefix: string;
  maxBytes: number;
  uploadExpiresIn: number;
  downloadExpiresIn: number;
  client: S3Client;
}

export class PersonalLoanProofStorageError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PersonalLoanProofStorageError";
  }
}

let cachedClient: { region: string; client: S3Client } | undefined;

export function closePersonalLoanProofStorage(): void {
  cachedClient?.client.destroy();
  cachedClient = undefined;
}

function setting(name: string, fallback?: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!value) {
    throw new PersonalLoanProofStorageError(
      `S3 storage is not configured: ${name} is required`,
      503,
    );
  }
  return value;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new PersonalLoanProofStorageError(
      `${name} must be a positive integer`,
      503,
    );
  }
  return value;
}

function expiration(name: string): number {
  const value = positiveInteger(name, 300);
  if (value > 900) {
    throw new PersonalLoanProofStorageError(
      `${name} must not exceed 900 seconds`,
      503,
    );
  }
  return value;
}

function prefixSetting(name: string, fallback: string): string {
  const value = setting(name, fallback).replace(/^\/+|\/+$/g, "");
  const segments = value.split("/");
  if (
    !value ||
    segments.some((segment) =>
      !segment ||
      segment === "." ||
      segment === ".." ||
      !/^[a-zA-Z0-9._-]+$/.test(segment)
    )
  ) {
    throw new PersonalLoanProofStorageError(
      `${name} is not a valid S3 prefix`,
      503,
    );
  }
  return value;
}

function getStorageConfig(): StorageConfig {
  const region = setting("AWS_REGION");
  const bucket = setting("AWS_S3_BUCKET");
  const prefix = prefixSetting(
    "AWS_S3_PERSONAL_LOAN_PROOFS_PREFIX",
    "loans/personal/disbursement-proofs",
  );
  const otherPrefixes = [
    process.env.AWS_S3_IMAGES_PREFIX?.trim() || "members/images",
    process.env.AWS_S3_DOCUMENTS_PREFIX?.trim() || "members/documents",
    process.env.AWS_S3_HR_TEMPLATES_PREFIX?.trim() || "hr/templates",
    process.env.AWS_S3_HR_DOCUMENTS_PREFIX?.trim() || "hr/employee-documents",
  ].map((value) => value.replace(/^\/+|\/+$/g, ""));
  if (
    otherPrefixes.some((other) =>
      prefix === other ||
      prefix.startsWith(`${other}/`) ||
      other.startsWith(`${prefix}/`)
    )
  ) {
    throw new PersonalLoanProofStorageError(
      "Personal loan proof S3 prefix must be separate from member and HR file prefixes",
      503,
    );
  }
  if (cachedClient?.region !== region) {
    cachedClient?.client.destroy();
    cachedClient = { region, client: new S3Client({ region }) };
  }
  const maxBytes = positiveInteger(
    "AWS_S3_MAX_PERSONAL_LOAN_PROOF_BYTES",
    10 * 1024 * 1024,
  );
  if (maxBytes > 10 * 1024 * 1024) {
    throw new PersonalLoanProofStorageError(
      "AWS_S3_MAX_PERSONAL_LOAN_PROOF_BYTES must not exceed 10485760",
      503,
    );
  }
  return {
    bucket,
    prefix,
    maxBytes,
    uploadExpiresIn: expiration("AWS_S3_UPLOAD_URL_TTL_SECONDS"),
    downloadExpiresIn: expiration("AWS_S3_DOWNLOAD_URL_TTL_SECONDS"),
    client: cachedClient.client,
  };
}

function isImageType(value: string): value is ProofImageType {
  return Object.hasOwn(imageTypes, value);
}

function validateFileName(fileName: string, contentType: ProofImageType): void {
  const extension = fileName.toLowerCase().split(".").at(-1);
  if (
    !fileName ||
    fileName.length > 255 ||
    fileName.trim() !== fileName ||
    /[\/\\\u0000-\u001f\u007f]/.test(fileName) ||
    !extension ||
    !imageTypes[contentType].extensions.some(
      (supportedExtension) => supportedExtension === extension,
    )
  ) {
    throw new PersonalLoanProofStorageError(
      "fileName must be a safe image filename with an extension matching contentType",
      400,
    );
  }
}

function getKey(
  applicationNumber: string,
  proofId: string,
  contentType: ProofImageType,
  config: StorageConfig,
  area: "pending" | "verified",
): string {
  if (!/^PL-\d{4}-\d{6,}$/.test(applicationNumber)) {
    throw new PersonalLoanProofStorageError("Invalid application number", 400);
  }
  const extension = imageTypes[contentType].extensions[0];
  return `${config.prefix}/${area}/${applicationNumber}/${proofId}.${extension}`;
}

function keyIsValid(
  key: string,
  applicationNumber: string,
  config: StorageConfig,
  area: "pending" | "verified",
): boolean {
  const escapedPrefix = config.prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedApplication = applicationNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escapedPrefix}/${area}/${escapedApplication}/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\\.(?:jpg|png|webp)$`,
  ).test(key);
}

function hasExpectedImageSignature(bytes: Uint8Array, contentType: ProofImageType): boolean {
  if (contentType === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (contentType === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  return bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
}

function prepareUpload(input: {
  applicationNumber: string;
  fileName: string;
  contentType: string;
  fileSize: number;
}) {
  if (!isImageType(input.contentType)) {
    throw new PersonalLoanProofStorageError(
      "Only JPEG, PNG, and WebP proof images are supported",
      400,
    );
  }
  validateFileName(input.fileName, input.contentType);
  const config = getStorageConfig();
  if (
    !Number.isSafeInteger(input.fileSize) ||
    input.fileSize <= 0 ||
    input.fileSize > config.maxBytes
  ) {
    throw new PersonalLoanProofStorageError(
      `fileSize must be between 1 and ${config.maxBytes} bytes`,
      400,
    );
  }
  const proofId = randomUUID();
  return {
    config,
    proofId,
    key: getKey(input.applicationNumber, proofId, input.contentType, config, "pending"),
  };
}

function isMissingObject(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
  return value.name === "NoSuchKey" || value.name === "NotFound" ||
    value.$metadata?.httpStatusCode === 404;
}

export async function createPersonalLoanProofUpload(input: {
  applicationNumber: string;
  fileName: string;
  contentType: string;
  fileSize: number;
}): Promise<{
  proofId: string;
  key: string;
  upload: {
    method: "POST";
    fileField: "file";
    url: string;
    fields: Record<string, string>;
    expiresIn: number;
  };
}> {
  const prepared = prepareUpload(input);
  const post = await createPresignedPost(prepared.config.client, {
    Bucket: prepared.config.bucket,
    Key: prepared.key,
    Expires: prepared.config.uploadExpiresIn,
    Fields: {
      "Content-Type": input.contentType,
      "x-amz-server-side-encryption": "AES256",
    },
    Conditions: [
      ["content-length-range", 1, prepared.config.maxBytes],
      ["eq", "$Content-Type", input.contentType],
      ["eq", "$x-amz-server-side-encryption", "AES256"],
    ],
  });
  return {
    proofId: prepared.proofId,
    key: prepared.key,
    upload: {
      method: "POST",
      fileField: "file",
      url: post.url,
      fields: post.fields,
      expiresIn: prepared.config.uploadExpiresIn,
    },
  };
}

export function preparePersonalLoanProofUpload(input: {
  applicationNumber: string;
  fileName: string;
  contentType: string;
  fileSize: number;
}): { proofId: string; key: string } {
  const { proofId, key } = prepareUpload(input);
  return { proofId, key };
}

export async function storePersonalLoanProofUpload(input: {
  applicationNumber: string;
  key: string;
  contentType: string;
  bytes: Uint8Array;
}): Promise<void> {
  const config = getStorageConfig();
  if (
    !keyIsValid(input.key, input.applicationNumber, config, "pending") ||
    !isImageType(input.contentType)
  ) {
    throw new PersonalLoanProofStorageError("Invalid personal loan proof object", 400);
  }
  if (!input.bytes.byteLength || input.bytes.byteLength > config.maxBytes) {
    throw new PersonalLoanProofStorageError(
      `fileSize must be between 1 and ${config.maxBytes} bytes`,
      400,
    );
  }
  if (!hasExpectedImageSignature(input.bytes, input.contentType)) {
    throw new PersonalLoanProofStorageError(
      "The uploaded file content is not a valid image of the declared type",
      400,
    );
  }
  try {
    await config.client.send(
      new PutObjectCommand({
        Bucket: config.bucket,
        Key: input.key,
        Body: Buffer.from(input.bytes),
        ContentLength: input.bytes.byteLength,
        ContentType: input.contentType,
        ServerSideEncryption: "AES256",
      }),
    );
  } catch (error) {
    throw new PersonalLoanProofStorageError(
      "The uploaded proof image could not be stored in S3",
      503,
      { cause: error },
    );
  }
}

export async function finalizePersonalLoanProofUpload(input: {
  applicationNumber: string;
  key: string;
  contentType: string;
  fileSize: number;
}): Promise<string> {
  const config = getStorageConfig();
  if (
    !keyIsValid(input.key, input.applicationNumber, config, "pending") ||
    !isImageType(input.contentType)
  ) {
    throw new PersonalLoanProofStorageError("Invalid personal loan proof object", 400);
  }

  let head;
  try {
    head = await config.client.send(
      new HeadObjectCommand({ Bucket: config.bucket, Key: input.key }),
    );
  } catch (error) {
    if (isMissingObject(error)) {
      throw new PersonalLoanProofStorageError(
        "The uploaded proof image was not found in S3",
        400,
      );
    }
    throw new PersonalLoanProofStorageError(
      "The uploaded proof image could not be verified in S3",
      503,
    );
  }
  if (
    !head.ContentLength ||
    head.ContentType !== input.contentType ||
    head.ServerSideEncryption !== "AES256" ||
    head.ContentLength !== input.fileSize ||
    head.ContentLength > config.maxBytes
  ) {
    throw new PersonalLoanProofStorageError(
      "The uploaded proof image does not match the approved type, size, or encryption",
      400,
    );
  }

  const sample = await config.client.send(
    new GetObjectCommand({
      Bucket: config.bucket,
      Key: input.key,
      Range: "bytes=0-15",
    }),
  );
  const bytes = await sample.Body?.transformToByteArray();
  if (!bytes || !hasExpectedImageSignature(bytes, input.contentType)) {
    throw new PersonalLoanProofStorageError(
      "The uploaded file content is not a valid image of the declared type",
      400,
    );
  }

  const proofId = input.key.split("/").at(-1)?.split(".")[0];
  if (!proofId) {
    throw new PersonalLoanProofStorageError("Invalid personal loan proof object", 400);
  }
  const finalKey = getKey(
    input.applicationNumber,
    proofId,
    input.contentType,
    config,
    "verified",
  );
  const encodedCopySource = `${config.bucket}/${input.key
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  try {
    await config.client.send(
      new CopyObjectCommand({
        Bucket: config.bucket,
        Key: finalKey,
        CopySource: encodedCopySource,
        MetadataDirective: "REPLACE",
        ContentType: input.contentType,
        ContentDisposition: "inline",
        ServerSideEncryption: "AES256",
      }),
    );
    await config.client.send(
      new DeleteObjectCommand({ Bucket: config.bucket, Key: input.key }),
    );
  } catch (error) {
    throw new PersonalLoanProofStorageError(
      "The uploaded proof image could not be finalized in S3",
      503,
      { cause: error },
    );
  }
  return finalKey;
}

export async function createPersonalLoanProofDownload(input: {
  applicationNumber: string;
  key: string;
  contentType: string;
}): Promise<{ url: string; expiresIn: number }> {
  const config = getStorageConfig();
  if (
    !keyIsValid(input.key, input.applicationNumber, config, "verified") ||
    !isImageType(input.contentType)
  ) {
    throw new PersonalLoanProofStorageError("Invalid personal loan proof object", 400);
  }
  try {
    const head = await config.client.send(
      new HeadObjectCommand({ Bucket: config.bucket, Key: input.key }),
    );
    if (
      head.ContentType !== input.contentType ||
      head.ServerSideEncryption !== "AES256" ||
      !head.ContentLength ||
      head.ContentLength > config.maxBytes
    ) {
      throw new PersonalLoanProofStorageError(
        "The stored proof image failed verification",
        400,
      );
    }
  } catch (error) {
    if (error instanceof PersonalLoanProofStorageError) throw error;
    if (isMissingObject(error)) {
      throw new PersonalLoanProofStorageError(
        "The stored proof image was not found in S3",
        404,
      );
    }
    throw new PersonalLoanProofStorageError(
      "The stored proof image could not be verified in S3",
      503,
      { cause: error },
    );
  }
  const url = await getSignedUrl(
    config.client,
    new GetObjectCommand({
      Bucket: config.bucket,
      Key: input.key,
      ResponseContentType: input.contentType,
      ResponseContentDisposition: "inline",
      ResponseCacheControl: "private, no-store",
    }),
    { expiresIn: config.downloadExpiresIn },
  );
  return { url, expiresIn: config.downloadExpiresIn };
}
