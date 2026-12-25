import { randomUUID } from "node:crypto";
import {
  DeleteObjectsCommand,
  HeadObjectCommand,
  GetObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { CreateMemberInput, UpdateMemberInput } from "./member.types";

export type MemberFileCategory = "image" | "document";

interface FileType {
  extension: string;
  contentType: string;
}

interface StorageConfig {
  bucket: string;
  prefixes: Record<MemberFileCategory, string>;
  uploadExpiresIn: number;
  downloadExpiresIn: number;
  maxBytes: Record<MemberFileCategory, number>;
  client: S3Client;
}

interface MemberFileUploadInput {
  category: MemberFileCategory;
  content_type: string;
  content_length: number;
}

export class MemberFileStorageError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "MemberFileStorageError";
  }
}

const fileTypes: Record<MemberFileCategory, readonly FileType[]> = {
  image: [
    { extension: "jpg", contentType: "image/jpeg" },
    { extension: "png", contentType: "image/png" },
    { extension: "webp", contentType: "image/webp" },
  ],
  document: [
    { extension: "pdf", contentType: "application/pdf" },
    { extension: "jpg", contentType: "image/jpeg" },
    { extension: "png", contentType: "image/png" },
  ],
};

let cachedClient: { region: string; client: S3Client } | undefined;

export function closeMemberFileStorage(): void {
  cachedClient?.client.destroy();
  cachedClient = undefined;
}

function requiredSetting(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new MemberFileStorageError(
      `S3 storage is not configured: ${name} is required`,
      503,
    );
  }
  return value;
}

function positiveIntegerSetting(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new MemberFileStorageError(`${name} must be a positive integer`, 503);
  }
  return value;
}

function expirationSetting(name: string): number {
  const value = positiveIntegerSetting(name, 300);
  if (value > 900) {
    throw new MemberFileStorageError(
      `${name} must not exceed 900 seconds`,
      503,
    );
  }
  return value;
}

function prefixSetting(name: string, fallback: string): string {
  const value = (process.env[name]?.trim() || fallback).replace(
    /^\/+|\/+$/g,
    "",
  );
  const segments = value.split("/");
  if (
    !value ||
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        !/^[a-zA-Z0-9._-]+$/.test(segment),
    )
  ) {
    throw new MemberFileStorageError(`${name} is not a valid S3 prefix`, 503);
  }
  return value;
}

function getStorageConfig(): StorageConfig {
  const region = requiredSetting("AWS_REGION");
  const bucket = requiredSetting("AWS_S3_BUCKET");
  const prefixes = {
    image: prefixSetting("AWS_S3_IMAGES_PREFIX", "members/images"),
    document: prefixSetting("AWS_S3_DOCUMENTS_PREFIX", "members/documents"),
  };
  if (prefixes.image === prefixes.document) {
    throw new MemberFileStorageError(
      "Image and document S3 prefixes must be different",
      503,
    );
  }

  if (cachedClient?.region !== region) {
    cachedClient?.client.destroy();
    cachedClient = { region, client: new S3Client({ region }) };
  }

  return {
    bucket,
    prefixes,
    uploadExpiresIn: expirationSetting("AWS_S3_UPLOAD_URL_TTL_SECONDS"),
    downloadExpiresIn: expirationSetting("AWS_S3_DOWNLOAD_URL_TTL_SECONDS"),
    maxBytes: {
      image: positiveIntegerSetting("AWS_S3_MAX_IMAGE_BYTES", 20 * 1024 * 1024),
      document: positiveIntegerSetting(
        "AWS_S3_MAX_DOCUMENT_BYTES",
        20 * 1024 * 1024,
      ),
    },
    client: cachedClient.client,
  };
}

function fileTypeForContentType(
  category: MemberFileCategory,
  contentType: string,
): FileType | undefined {
  return fileTypes[category].find(
    (fileType) => fileType.contentType === contentType,
  );
}

function categoryForKey(
  key: string,
  config: StorageConfig,
): MemberFileCategory | undefined {
  for (const category of ["image", "document"] as const) {
    const prefix = `${config.prefixes[category]}/`;
    if (!key.startsWith(prefix)) {
      continue;
    }

    const leaf = key.slice(prefix.length);
    const match =
      /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([a-z0-9]+)$/.exec(
        leaf,
      );
    if (
      match &&
      fileTypes[category].some((type) => type.extension === match[2])
    ) {
      return category;
    }
  }
  return undefined;
}

function isMissingObjectError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const candidate = error as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    candidate.name === "NotFound" ||
    candidate.name === "NoSuchKey" ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

async function headMemberFile(
  key: string,
  config: StorageConfig,
): Promise<{ category: MemberFileCategory; contentType: string }> {
  const category = categoryForKey(key, config);
  if (!category) {
    throw new MemberFileStorageError("Invalid member file key", 400);
  }

  let head;
  try {
    head = await config.client.send(
      new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
    );
  } catch (error) {
    if (isMissingObjectError(error)) {
      throw new MemberFileStorageError(
        "The referenced file was not found in S3",
        400,
      );
    }
    throw error;
  }

  const contentType = head.ContentType;
  const fileType = fileTypes[category].find(
    (type) => type.contentType === contentType,
  );
  if (
    !fileType ||
    !key.endsWith(`.${fileType.extension}`) ||
    head.ServerSideEncryption !== "AES256" ||
    !head.ContentLength ||
    head.ContentLength > config.maxBytes[category]
  ) {
    throw new MemberFileStorageError(
      "The referenced S3 file has an unsupported type or size",
      400,
    );
  }

  return { category, contentType: fileType.contentType };
}

export async function createMemberFileUpload(
  input: MemberFileUploadInput,
): Promise<{
  method: "POST";
  file_field: "file";
  key: string;
  url: string;
  fields: Record<string, string>;
  expires_in: number;
}> {
  const fileType = fileTypeForContentType(input.category, input.content_type);
  if (!fileType) {
    throw new MemberFileStorageError(
      "Unsupported content type for this file category",
      400,
    );
  }
  const config = getStorageConfig();
  if (
    !Number.isSafeInteger(input.content_length) ||
    input.content_length <= 0 ||
    input.content_length > config.maxBytes[input.category]
  ) {
    throw new MemberFileStorageError(
      `File size must be between 1 and ${config.maxBytes[input.category]} bytes`,
      400,
    );
  }

  const key = `${config.prefixes[input.category]}/${randomUUID()}.${fileType.extension}`;
  const post = await createPresignedPost(config.client, {
    Bucket: config.bucket,
    Key: key,
    Expires: config.uploadExpiresIn,
    Fields: {
      "Content-Type": fileType.contentType,
      "x-amz-server-side-encryption": "AES256",
    },
    Conditions: [
      ["content-length-range", 1, config.maxBytes[input.category]],
      ["eq", "$Content-Type", fileType.contentType],
      ["eq", "$x-amz-server-side-encryption", "AES256"],
    ],
  });

  return {
    method: "POST",
    file_field: "file",
    key,
    url: post.url,
    fields: post.fields,
    expires_in: config.uploadExpiresIn,
  };
}

export async function createMemberFileDownload(
  key: string,
  inline = false,
): Promise<{ url: string; expires_in: number }> {
  const config = getStorageConfig();
  const file = await headMemberFile(key, config);
  return signDownload(config, key, file.contentType, inline || file.category === "image");
}

export async function createProfilePhotoDownload(
  role: "member" | "employee",
  reference: string,
): Promise<{ url: string; expires_in: number } | null> {
  const config = getStorageConfig();
  if (role === "member") {
    if (categoryForKey(reference, config) !== "image") return null;
    return createMemberFileDownload(reference, true);
  }

  // Employee profiles have no photo column. Each user has one private object,
  // named by the database UUID, independent of the uploaded image format.
  const key = `employees/photos/${reference}`;
  let head;
  try {
    head = await config.client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
  } catch (error) {
    if (isMissingObjectError(error)) return null;
    throw error;
  }
  if (!head.ContentType || !fileTypeForContentType("image", head.ContentType) ||
      !head.ContentLength || head.ContentLength > config.maxBytes.image) return null;
  return signDownload(config, key, head.ContentType, true);
}

async function signDownload(config: StorageConfig, key: string, contentType: string, inline: boolean) {
  const command = new GetObjectCommand({
    Bucket: config.bucket,
    Key: key,
    ResponseContentType: contentType,
    ResponseContentDisposition:
      inline ? "inline" : "attachment",
  });
  const url = await getSignedUrl(config.client, command, {
    expiresIn: config.downloadExpiresIn,
  });

  return { url, expires_in: config.downloadExpiresIn };
}

export async function deleteMemberFiles(keys: readonly string[]): Promise<void> {
  const uniqueKeys = [...new Set(keys)];
  if (!uniqueKeys.length) {
    return;
  }

  const config = getStorageConfig();
  if (uniqueKeys.some((key) => !categoryForKey(key, config))) {
    throw new MemberFileStorageError("Invalid member file key", 400);
  }

  for (let offset = 0; offset < uniqueKeys.length; offset += 1000) {
    const response = await config.client.send(
      new DeleteObjectsCommand({
        Bucket: config.bucket,
        Delete: {
          Objects: uniqueKeys
            .slice(offset, offset + 1000)
            .map((Key) => ({ Key })),
          Quiet: true,
        },
      }),
    );
    if (response.Errors?.length) {
      throw new MemberFileStorageError(
        "Some member files could not be deleted from S3",
        503,
      );
    }
  }
}

export async function validateMemberFileReferences(
  input: CreateMemberInput | UpdateMemberInput,
): Promise<void> {
  const references: Array<{
    key: string;
    category: MemberFileCategory;
  }> = [];
  if (input.photograph_reference) {
    references.push({ key: input.photograph_reference, category: "image" });
  }
  if (input.id_proof_reference) {
    references.push({ key: input.id_proof_reference, category: "document" });
  }
  for (const key of input.kyc_document_references ?? []) {
    references.push({ key, category: "document" });
  }
  if (!references.length) {
    return;
  }

  const config = getStorageConfig();
  const uniqueReferences = [
    ...new Map(references.map((reference) => [reference.key, reference])).values(),
  ];
  await Promise.all(
    uniqueReferences.map(async ({ key, category }) => {
      const file = await headMemberFile(key, config);
      if (file.category !== category) {
        throw new MemberFileStorageError(
          "File is stored under the wrong S3 category",
          400,
        );
      }
    }),
  );
}
