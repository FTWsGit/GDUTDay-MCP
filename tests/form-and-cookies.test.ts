import { describe, expect, it } from "vitest";
import { CookieJar } from "../src/protocol/cookies.js";
import { encodeFormComponent, FormFields } from "../src/protocol/form.js";

describe("FormFields", () => {
  it("preserves empty-name salt field and insertion order", () => {
    const f = new FormFields();
    f.add("execution", "abc");
    f.add("", "xaOfScaw6epvgypH");
    f.set("username", "3120000001");
    f.set("password", "a+b/c==");
    f.set("captcha", "");
    expect(f.encode()).toBe(
      "execution=abc&=xaOfScaw6epvgypH&username=3120000001&password=a%2Bb%2Fc%3D%3D&captcha=",
    );
  });

  it("encodes space as + and UTF-8 bytes properly", () => {
    expect(encodeFormComponent("a b+c/d=e")).toBe("a+b%2Bc%2Fd%3De");
  });
});

describe("CookieJar", () => {
  it("matches domain, path, secure, and expiry rules", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const jar = new CookieJar();
    jar.ingestSetCookies(
      "https://authserver.gdut.edu.cn/authserver/login",
      [
        "JSESSIONID=auth1; Path=/authserver; HttpOnly; Secure",
        "CASTGC=tgt1; Domain=.gdut.edu.cn; Path=/; Max-Age=3600",
        "EXPIRED=gone; Path=/; Max-Age=0",
      ],
      now,
    );

    expect(jar.cookieHeaderFor("https://authserver.gdut.edu.cn/authserver/login", now)).toBe(
      "JSESSIONID=auth1; CASTGC=tgt1",
    );
    expect(jar.cookieHeaderFor("http://authserver.gdut.edu.cn/authserver/login", now)).toBe(
      "CASTGC=tgt1",
    );
    expect(jar.cookieHeaderFor("https://jxfw.gdut.edu.cn/", now)).toBe("CASTGC=tgt1");
    expect(jar.summarizeDomains(now)).toEqual({
      "authserver.gdut.edu.cn": ["JSESSIONID"],
      "gdut.edu.cn": ["CASTGC"],
    });
    expect(jar.cookieHeaderFor("https://authserver.gdut.edu.cn/authserver/login", now + 4000_000)).toBe(
      "JSESSIONID=auth1",
    );
  });
});
