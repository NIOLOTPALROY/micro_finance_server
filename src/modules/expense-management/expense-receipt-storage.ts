import { randomUUID } from "node:crypto";
import {
  HeadObjectCommand,
  GetObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { ExpenseReceiptUploadInput } from "./expense.types";

interface ReceiptStorageConfig {
  bucket: string;
  prefix: string;
  uploadExpiresIn: number;
  downloadExpiresIn: number;
  maxBytes: number;
  client: S3Client;
}

const receiptTypes = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
} as const;

let cachedClient: { region: string; client: S3Client } | undefined;

export class ExpenseReceiptStorageError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "ExpenseReceiptStorageError";
  }
}

export function closeExpenseReceiptStorage(): void {
  cachedClient?.client.destroy();
  cachedClient = undefined;
}

function setting(name: string, fallback?: string): string {
  const value = process.env[name]?.trim() || fallback;
  if (!value) {
    throw new ExpenseReceiptStorageError(
      `Expense receipt storage is not configured: ${name} is required`,
      503,
    );
  }
  return value;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new ExpenseReceiptStorageError(`${name} must be a positive integer`, 503);
  }
  return value;
}

function expiresIn(name: string): number {
  const value = positiveInteger(name, 300);
  if (value > 900) {
    throw new ExpenseReceiptStorageError(`${name} must not exceed 900 seconds`, 503);
  }
  return value;
}

function getConfig(): ReceiptStorageConfig {
  const region = setting("AWS_REGION");
  const bucket = setting("AWS_S3_BUCKET");
  const prefix = setting("AWS_S3_EXPENSE_RECEIPTS_PREFIX", "expenses/receipts")
    .replace(/^\/+|\/+$/g, "");
  if (
    !prefix ||
    prefix.split("/").some(
      (part) => !part || part === "." || part === ".." || !/^[a-zA-Z0-9._-]+$/.test(part),
    )
  ) {
    throw new ExpenseReceiptStorageError(
      "AWS_S3_EXPENSE_RECEIPTS_PREFIX is not a valid S3 prefix",
      503,
    );
  }

  if (cachedClient?.region !== region) {
    cachedClient?.client.destroy();
    cachedClient = { region, client: new S3Client({ region }) };
  }
  const maxBytes = process.env.AWS_S3_MAX_EXPENSE_RECEIPT_BYTES?.trim()
    ? positiveInteger("AWS_S3_MAX_EXPENSE_RECEIPT_BYTES", 20 * 1024 * 1024)
    : positiveInteger("AWS_S3_MAX_DOCUMENT_BYTES", 20 * 1024 * 1024);

  return {
    bucket,
    prefix,
    uploadExpiresIn: expiresIn("AWS_S3_UPLOAD_URL_TTL_SECONDS"),
    downloadExpiresIn: expiresIn("AWS_S3_DOWNLOAD_URL_TTL_SECONDS"),
    maxBytes,
    client: cachedClient.client,
  };
}

function validateKey(key: string, config: ReceiptStorageConfig): string {
  const prefix = `${config.prefix}/`;
  if (!key.startsWith(prefix)) {
    throw new ExpenseReceiptStorageError("Invalid expense receipt key", 400);
  }
  const leaf = key.slice(prefix.length);
  const match =
    /^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(pdf|jpg|png)$/.exec(
      leaf,
    );
  if (!match) {
    throw new ExpenseReceiptStorageError("Invalid expense receipt key", 400);
  }
  return match[2] === "jpg" ? "image/jpeg" : match[2] === "png" ? "image/png" : "application/pdf";
}

export async function createExpenseReceiptUpload(
  input: ExpenseReceiptUploadInput,
): Promise<{
  method: "POST";
  file_field: "file";
  key: string;
  url: string;
  fields: Record<string, string>;
  expires_in: number;
}> {
  const extension = receiptTypes[input.content_type as keyof typeof receiptTypes];
  if (!extension) {
    throw new ExpenseReceiptStorageError(
      "Expense receipts must be PDF, JPG, JPEG, or PNG files",
      400,
    );
  }
  const config = getConfig();
  if (
    !Number.isSafeInteger(input.content_length) ||
    input.content_length <= 0 ||
    input.content_length > config.maxBytes
  ) {
    throw new ExpenseReceiptStorageError(
      `File size must be between 1 and ${config.maxBytes} bytes`,
      400,
    );
  }

  const key = `${config.prefix}/${randomUUID()}.${extension}`;
  const post = await createPresignedPost(config.client, {
    Bucket: config.bucket,
    Key: key,
    Expires: config.uploadExpiresIn,
    Fields: {
      "Content-Type": input.content_type,
      "x-amz-server-side-encryption": "AES256",
    },
    Conditions: [
      ["content-length-range", 1, config.maxBytes],
      ["eq", "$Content-Type", input.content_type],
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

export async function validateExpenseReceiptObject(
  key: string,
  expectedContentType: string,
  expectedContentLength: number,
): Promise<void> {
  const config = getConfig();
  const contentType = validateKey(key, config);
  if (contentType !== expectedContentType) {
    throw new ExpenseReceiptStorageError(
      "Expense receipt file type does not match the upload record",
      400,
    );
  }
  let head;
  try {
    head = await config.client.send(
      new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
    );
  } catch (error) {
    const candidate = error as {
      name?: string;
      $metadata?: { httpStatusCode?: number };
    };
    if (
      candidate.name === "NotFound" ||
      candidate.name === "NoSuchKey" ||
      candidate.$metadata?.httpStatusCode === 404
    ) {
      throw new ExpenseReceiptStorageError(
        "The uploaded expense receipt was not found in S3",
        400,
      );
    }
    throw error;
  }
  if (
    head.ContentType !== expectedContentType ||
    head.ContentLength !== expectedContentLength ||
    head.ServerSideEncryption !== "AES256" ||
    !head.ContentLength ||
    head.ContentLength > config.maxBytes
  ) {
    throw new ExpenseReceiptStorageError(
      "The uploaded expense receipt has an unsupported type, size, or encryption setting",
      400,
    );
  }
}

export async function createExpenseReceiptDownload(
  key: string,
): Promise<{ url: string; expires_in: number }> {
  const config = getConfig();
  const contentType = validateKey(key, config);
  let head;
  try {
    head = await config.client.send(
      new HeadObjectCommand({ Bucket: config.bucket, Key: key }),
    );
  } catch (error) {
    const candidate = error as {
      name?: string;
      $metadata?: { httpStatusCode?: number };
    };
    if (
      candidate.name === "NotFound" ||
      candidate.name === "NoSuchKey" ||
      candidate.$metadata?.httpStatusCode === 404
    ) {
      throw new ExpenseReceiptStorageError(
        "The expense receipt was not found in S3",
        404,
      );
    }
    throw error;
  }
  if (
    head.ContentType !== contentType ||
    head.ServerSideEncryption !== "AES256" ||
    !head.ContentLength ||
    head.ContentLength > config.maxBytes
  ) {
    throw new ExpenseReceiptStorageError(
      "The stored expense receipt has an unsupported type, size, or encryption setting",
      400,
    );
  }
  const url = await getSignedUrl(
    config.client,
    new GetObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ResponseContentType: contentType,
      ResponseContentDisposition: "attachment",
    }),
    { expiresIn: config.downloadExpiresIn },
  );
  return { url, expires_in: config.downloadExpiresIn };
}
