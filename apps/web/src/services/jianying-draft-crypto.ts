/*
 * Offline JianyingPro draft decryptor.
 *
 * Algorithm adapted from si-wang-wen-xuan/JY-Draft-Decrypt:
 * https://github.com/si-wang-wen-xuan/JY-Draft-Decrypt
 *
 * MIT License
 *
 * Copyright (c) 2026 si_wang (https://github.com/si-wang-wen-xuan)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

const OFFSETS = [
  0x00, 0x07, 0x14, 0x21, 0x28, 0x2F,
  0x3B, 0x42, 0x4C, 0x59, 0x63, 0x7F,
] as const;
const MIN_ENCRYPTED_LENGTH = 131;
const GCM_TAG_BYTES = 16;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

export class JianyingDraftDecryptError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "JianyingDraftDecryptError";
  }
}

function containsOffset(index: number): boolean {
  return OFFSETS.some((offset) => index >= offset && index < offset + 4);
}

function asciiBytes(value: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(value.length));
  for (let index = 0; index < value.length; index += 1) {
    bytes[index] = value.charCodeAt(index);
  }
  return bytes;
}

function base64Bytes(value: string): Uint8Array<ArrayBuffer> {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch (error) {
    throw new JianyingDraftDecryptError("剪映加密草稿的 Base64 数据无效。", { cause: error });
  }
}

function encryptedText(data: Uint8Array): string {
  try {
    return UTF8.decode(data).trim();
  } catch (error) {
    throw new JianyingDraftDecryptError("剪映加密草稿不是有效的 UTF-8 文本。", { cause: error });
  }
}

/**
 * Decrypts drafts written by JianyingPro. The AES-256 key and GCM nonce are
 * muxed into twelve fixed four-character ranges in the ciphertext itself.
 */
export async function decryptJianyingDraftBytes(data: Uint8Array): Promise<Uint8Array> {
  const text = encryptedText(data);
  if (text.length < MIN_ENCRYPTED_LENGTH) {
    throw new JianyingDraftDecryptError("剪映加密草稿过短，文件可能已损坏。");
  }

  const key = asciiBytes(
    OFFSETS.slice(0, 8).map((offset) => text.slice(offset, offset + 4)).join(""),
  );
  const iv = asciiBytes(
    OFFSETS.slice(8).map((offset) => text.slice(offset, offset + 4)).join(""),
  );
  const muxed = Array.from(text)
    .filter((_, index) => !containsOffset(index))
    .join("");
  if (muxed.length % 4 !== 0) {
    throw new JianyingDraftDecryptError("剪映加密草稿的 Base64 长度无效。");
  }

  const payload = base64Bytes(muxed);
  if (payload.length <= GCM_TAG_BYTES) {
    throw new JianyingDraftDecryptError("剪映加密草稿的密文数据无效。");
  }

  try {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      key,
      { name: "AES-GCM" },
      false,
      ["decrypt"],
    );
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, tagLength: 128 },
      cryptoKey,
      payload,
    );
    return new Uint8Array(plain);
  } catch (error) {
    throw new JianyingDraftDecryptError(
      "剪映加密草稿校验失败。草稿可能已损坏，或来自尚未适配的剪映版本。",
      { cause: error },
    );
  }
}
