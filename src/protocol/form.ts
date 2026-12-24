const UNRESERVED = new Set(
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.*".split(""),
);
const HEX = "0123456789ABCDEF";

/**
 * HTML application/x-www-form-urlencoded component encoding.
 * Preserves A-Za-z0-9-_.* ; space -> '+' ; all other UTF-8 bytes -> %XX.
 * Critical for Base64 AES ciphertexts containing '+', '/', '='.
 */
export function encodeFormComponent(value: string): string {
  let allUnreserved = true;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i] ?? "";
    if (!UNRESERVED.has(ch)) {
      allUnreserved = false;
      break;
    }
  }
  if (allUnreserved) return value;

  const bytes = Buffer.from(value, "utf8");
  let out = "";
  for (const b of bytes) {
    const ch = String.fromCharCode(b);
    if (UNRESERVED.has(ch)) {
      out += ch;
    } else if (b === 0x20) {
      out += "+";
    } else {
      out += "%" + HEX[(b >> 4) & 0x0f] + HEX[b & 0x0f];
    }
  }
  return out;
}

/**
 * Insertion-ordered form builder that explicitly allows empty field names
 * (required for `#pwdEncryptSalt` which has no `name` attribute).
 */
export class FormFields {
  private readonly entries: Array<[string, string]> = [];

  public get size(): number {
    return this.entries.length;
  }

  public add(name: string, value: string | null | undefined): this {
    this.entries.push([name, value ?? ""]);
    return this;
  }

  public addAll(record: Record<string, string | null | undefined>): this {
    for (const [k, v] of Object.entries(record)) {
      this.add(k, v);
    }
    return this;
  }

  public set(name: string, value: string | null | undefined): this {
    const idx = this.entries.findIndex(([k]) => k === name);
    if (idx >= 0) {
      this.entries[idx] = [name, value ?? ""];
    } else {
      this.add(name, value);
    }
    return this;
  }

  public get(name: string): string | undefined {
    return this.entries.find(([k]) => k === name)?.[1];
  }

  public encode(): string {
    return this.entries
      .map(([k, v]) => `${encodeFormComponent(k)}=${encodeFormComponent(v)}`)
      .join("&");
  }

  public toString(): string {
    return this.encode();
  }
}
