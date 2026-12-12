import { describe, expect, it } from "vitest";
import {
  decryptJianyingDraftBytes,
  JianyingDraftDecryptError,
} from "./jianying-draft-crypto";

const OFFSETS = [
  0x00, 0x07, 0x14, 0x21, 0x28, 0x2F,
  0x3B, 0x42, 0x4C, 0x59, 0x63, 0x7F,
];
const KEY = "0123456789abcdefghijklmnopqrstuv";
const IV = "fedcba9876543210";

function base64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function muxCiphertext(ciphertext: Uint8Array): Uint8Array {
  const encoded = base64(ciphertext);
  const inserts = [
    ...Array.from({ length: 8 }, (_, index) => KEY.slice(index * 4, index * 4 + 4)),
    ...Array.from({ length: 4 }, (_, index) => IV.slice(index * 4, index * 4 + 4)),
  ];
  const output = new Array<string>(encoded.length + 48);
  let source = 0;
  for (let index = 0; index < output.length; index += 1) {
    const offsetIndex = OFFSETS.findIndex((offset) => index >= offset && index < offset + 4);
    if (offsetIndex >= 0) {
      output[index] = inserts[offsetIndex][index - OFFSETS[offsetIndex]];
    } else {
      output[index] = encoded[source];
      source += 1;
    }
  }
  return new TextEncoder().encode(output.join(""));
}

async function encryptFixture(value: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(KEY),
    { name: "AES-GCM" },
    false,
    ["encrypt"],
  );
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: new TextEncoder().encode(IV), tagLength: 128 },
    key,
    new TextEncoder().encode(value),
  );
  return muxCiphertext(new Uint8Array(encrypted));
}

describe("decryptJianyingDraftBytes", () => {
  it("decrypts the JianyingPro muxed AES-256-GCM format", async () => {
    const plaintext = '{"name":"测试草稿","tracks":[],"materials":{}}';
    const encrypted = await encryptFixture(plaintext);

    const result = await decryptJianyingDraftBytes(encrypted);

    expect(new TextDecoder().decode(result)).toBe(plaintext);
  });

  it("rejects a modified authentication tag", async () => {
    const encrypted = await encryptFixture('{"name":"测试草稿"}');
    encrypted[encrypted.length - 3] = encrypted[encrypted.length - 3] === 65 ? 66 : 65;

    await expect(decryptJianyingDraftBytes(encrypted)).rejects.toBeInstanceOf(
      JianyingDraftDecryptError,
    );
  });
});
