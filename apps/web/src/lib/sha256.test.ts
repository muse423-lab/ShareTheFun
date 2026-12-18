import { describe, expect, it } from "vitest";
import { sha256Bytes, sha256Hex } from "./sha256";

describe("sha256", () => {
  it("matches known vectors in the pure-JS fallback", () => {
    const enc = new TextEncoder();
    expect(sha256Bytes(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Bytes(enc.encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      sha256Bytes(enc.encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  it("accepts ArrayBuffer and views in sha256Hex", async () => {
    const bytes = new TextEncoder().encode("abc");
    const expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    expect(await sha256Hex(bytes.buffer as ArrayBuffer)).toBe(expected);
    expect(await sha256Hex(bytes)).toBe(expected);
  });
});
