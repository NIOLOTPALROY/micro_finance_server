import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";

const keyLength = 64;

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        scryptCallback(password, salt, keyLength, (error, key) => {
            if (error) {
                reject(error);
            } else {
                resolve(key);
            }
        });
    });
}

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await deriveKey(password, salt);
    return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(
    password: string,
    storedHash: string,
): Promise<boolean> {
    if (storedHash.startsWith("scrypt$")) {
        const [, saltHex, keyHex, ...extra] = storedHash.split("$");
        if (
            !saltHex ||
            !keyHex ||
            extra.length > 0 ||
            !/^[\da-f]+$/i.test(saltHex) ||
            !/^[\da-f]+$/i.test(keyHex)
        ) {
            return false;
        }

        const salt = Buffer.from(saltHex, "hex");
        const expectedKey = Buffer.from(keyHex, "hex");
        if (salt.length !== 16 || expectedKey.length !== keyLength) {
            return false;
        }
        const actualKey = await deriveKey(password, salt);
        return timingSafeEqual(actualKey, expectedKey);
    }

    const legacyHash = createHash("sha256").update(password).digest();
    const expectedLegacyHash = Buffer.from(storedHash, "hex");
    return expectedLegacyHash.length === legacyHash.length &&
        timingSafeEqual(legacyHash, expectedLegacyHash);
}
