import { createCipheriv, createDecipheriv, randomInt } from "node:crypto";
import { GdutError } from "../errors.js";

/** Exact 48-char alphabet from GDUT authserver encrypt.js. */
export const AES_CHARS = "ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678";
export const RANDOM_PREFIX_LENGTH = 64;
export const IV_LENGTH = 16;

export const LEGACY_PREFIX =
  "J69IVxcXqvqNhvk1J69IVxcXqvqNhvk1J69IVxcXqvqNhvk1J69IVxcXqvqNhvk1";
export const LEGACY_IV = "Jisniwqjwqjwqjww";

if (AES_CHARS.length !== 48) {
  throw new Error(`AES_CHARS must have length 48, got ${AES_CHARS.length}`);
}

export type IntRng = (maxExclusive: number) => number;

export function randomString(length: number, rng: IntRng = (max) => randomInt(max)): string {
  if (length < 0) throw new Error(`length cannot be negative: ${length}`);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += AES_CHARS[rng(AES_CHARS.length)] ?? "";
  }
  return out;
}

export function isValidSalt(salt: string | null | undefined): boolean {
  if (!salt) return false;
  const len = Buffer.byteLength(salt.trim(), "utf8");
  return len === 16 || len === 24 || len === 32;
}

function aesAlgorithmForKeyLength(len: number): string {
  if (len === 16) return "aes-128-cbc";
  if (len === 24) return "aes-192-cbc";
  if (len === 32) return "aes-256-cbc";
  throw new GdutError(
    "PARSE",
    `登录页 pwdEncryptSalt 长度异常 (${len} 字节)，无法进行 AES 加密`,
  );
}

function aesCbcEncryptBase64(data: string, key: string, iv: string): string {
  const keyBytes = Buffer.from(key, "utf8");
  const alg = aesAlgorithmForKeyLength(keyBytes.length);
  const ivBytes = Buffer.from(iv, "utf8");
  if (ivBytes.length !== IV_LENGTH) {
    throw new GdutError("PARSE", `AES IV 长度必须为 ${IV_LENGTH} 字节，收到 ${ivBytes.length}`);
  }
  try {
    const cipher = createCipheriv(alg, keyBytes, ivBytes);
    const enc = Buffer.concat([cipher.update(data, "utf8"), cipher.final()]);
    return enc.toString("base64");
  } catch (cause) {
    throw new GdutError("PARSE", "登录密码加密失败", {
      detail: cause instanceof Error ? cause.message : String(cause),
      cause,
    });
  }
}

export function encryptPassword(
  plaintext: string,
  salt: string | null | undefined,
  rng?: IntRng,
): string {
  if (!salt) return plaintext;
  const key = salt.trim();
  const prefix = randomString(RANDOM_PREFIX_LENGTH, rng);
  const iv = randomString(IV_LENGTH, rng);
  return aesCbcEncryptBase64(prefix + plaintext, key, iv);
}

export function encryptDeterministic(
  plaintext: string,
  salt: string,
  prefix: string = LEGACY_PREFIX,
  iv: string = LEGACY_IV,
): string {
  if (prefix.length % 16 !== 0) {
    throw new Error(`prefix length must be a multiple of 16, got ${prefix.length}`);
  }
  return aesCbcEncryptBase64(prefix + plaintext, salt.trim(), iv);
}

export function decryptStripPrefix(cipherBase64: string, key: string, iv: string): string {
  const keyBytes = Buffer.from(key.trim(), "utf8");
  const alg = aesAlgorithmForKeyLength(keyBytes.length);
  const decipher = createDecipheriv(alg, keyBytes, Buffer.from(iv, "utf8"));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(cipherBase64, "base64")),
    decipher.final(),
  ]).toString("utf8");
  return plain.length > RANDOM_PREFIX_LENGTH ? plain.slice(RANDOM_PREFIX_LENGTH) : plain;
}
