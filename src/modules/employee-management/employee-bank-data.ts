import {
    createCipheriv,
    createDecipheriv,
    randomBytes,
} from "node:crypto";

export const EMPLOYEE_BANK_FIELDS = [
    "bank_name",
    "bank_branch_name",
    "bank_account_holder_name",
    "bank_account_number",
    "bank_account_type",
    "bank_ifsc_code",
] as const;

export type EmployeeBankField = (typeof EMPLOYEE_BANK_FIELDS)[number];
export type EmployeeBankDetails = Record<EmployeeBankField, string | null>;

export interface EncryptedEmployeeBankDetails {
    nonce: Buffer;
    ciphertext: Buffer;
    auth_tag: Buffer;
}

export class EmployeeBankEncryptionConfigurationError extends Error {
    readonly statusCode = 503;

    constructor() {
        super("Employee bank details are unavailable because encryption is not configured");
        this.name = "EmployeeBankEncryptionConfigurationError";
    }
}

function getEncryptionKey(): Buffer {
    const key = process.env.MEMBER_DATA_ENCRYPTION_KEY;
    if (!key || !/^[0-9a-fA-F]{64}$/.test(key)) {
        throw new EmployeeBankEncryptionConfigurationError();
    }
    return Buffer.from(key, "hex");
}

export function emptyEmployeeBankDetails(): EmployeeBankDetails {
    return Object.fromEntries(EMPLOYEE_BANK_FIELDS.map((field) => [field, null])) as EmployeeBankDetails;
}

export function hasEmployeeBankDetails(details: EmployeeBankDetails): boolean {
    return EMPLOYEE_BANK_FIELDS.some((field) => details[field] !== null);
}

export function encryptEmployeeBankDetails(
    details: EmployeeBankDetails,
): EncryptedEmployeeBankDetails {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), nonce);
    const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(details), "utf8"),
        cipher.final(),
    ]);
    return { nonce, ciphertext, auth_tag: cipher.getAuthTag() };
}

export function decryptEmployeeBankDetails(
    encrypted: EncryptedEmployeeBankDetails,
): EmployeeBankDetails {
    const decipher = createDecipheriv(
        "aes-256-gcm",
        getEncryptionKey(),
        encrypted.nonce,
    );
    decipher.setAuthTag(encrypted.auth_tag);
    const plaintext = Buffer.concat([
        decipher.update(encrypted.ciphertext),
        decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plaintext) as EmployeeBankDetails;
}
