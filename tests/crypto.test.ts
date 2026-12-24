import { describe, expect, it } from "vitest";
import {
  AES_CHARS,
  decryptStripPrefix,
  encryptDeterministic,
  encryptPassword,
  isValidSalt,
  LEGACY_IV,
  LEGACY_PREFIX,
  randomString,
} from "../src/protocol/crypto.js";

describe("authserver crypto", () => {
  const realSalt = "xaOfScaw6epvgypH";
  const goldenCipherBase64 =
    "PGcL+pVo35QDmj6ESVEXwHXaNFDWEVpSocZNgniIWiqLs/Ttv9odcD4bgyfjP6hUibontEiHULKNtVc3aInybAfKTi83GSUm4bmErcOOldM=";

  it("matches OpenSSL golden ciphertext byte-for-byte", () => {
    const actual = encryptDeterministic("mypassword123", realSalt, LEGACY_PREFIX, LEGACY_IV);
    expect(actual).toBe(goldenCipherBase64);
  });

  it("uses 48-char alphabet and produces unique random ciphertexts", () => {
    expect(AES_CHARS).toHaveLength(48);
    const a = encryptPassword("mypassword123", realSalt);
    const b = encryptPassword("mypassword123", realSalt);
    expect(a).not.toBe(b);
    expect(decryptStripPrefix(a, realSalt, "AAAAAAAAAAAAAAAA")).toBe("mypassword123");
    expect(decryptStripPrefix(b, realSalt, "BBBBBBBBBBBBBBBB")).toBe("mypassword123");
  });

  it("returns plaintext when salt is empty and throws on invalid salt length", () => {
    expect(encryptPassword("secret", "")).toBe("secret");
    expect(encryptPassword("secret", null)).toBe("secret");
    expect(isValidSalt(realSalt)).toBe(true);
    expect(isValidSalt("short")).toBe(false);
    expect(() => encryptPassword("secret", "short")).toThrow();
  });

  it("randomString generates only chars from AES_CHARS", () => {
    const s = randomString(64);
    expect(s).toHaveLength(64);
    for (const ch of s) {
      expect(AES_CHARS.includes(ch)).toBe(true);
    }
  });
});
