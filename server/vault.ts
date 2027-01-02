// Encryption of what lies on the disk: the photos and the secrets of the sign-in codes. AES-256-GCM also notices a changed
// file and a photo that was moved to another patient, because the place it belongs to is part of the seal.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { ImageStore } from "./images.js";

export type Vault = { seal(data: Buffer, place: string): Buffer; open(sealed: Buffer, place: string): Buffer };

const MARK = Buffer.from("VEYA1");
const [ID, IV, TAG] = [4, 12, 16];
const isSealed = (data: Buffer) => data.subarray(0, MARK.length).equals(MARK);

/** "keys": 64 hexadecimal digits. Several keys with commas: the first one writes, all of them read. */
export function createVault(keys: string): Vault {
  const known = keys.split(",").map((text) => {
    if (!/^[0-9a-f]{64}$/i.test(text.trim())) throw new Error("DATA_KEY must be 64 hexadecimal digits: openssl rand -hex 32");
    const key = Buffer.from(text.trim(), "hex");
    return { key, id: createHash("sha256").update(key).digest().subarray(0, ID) };
  });
  return {
    seal(data, place) {
      const iv = randomBytes(IV);
      const cipher = createCipheriv("aes-256-gcm", known[0].key, iv).setAAD(Buffer.from(place));
      const body = Buffer.concat([cipher.update(data), cipher.final()]);
      return Buffer.concat([MARK, known[0].id, iv, cipher.getAuthTag(), body]);
    },
    open(sealed, place) {
      const part = (start: number, length?: number) => sealed.subarray(MARK.length + start, length === undefined ? undefined : MARK.length + start + length);
      const found = isSealed(sealed) && known.find(({ id }) => id.equals(part(0, ID)));
      if (!found) throw new Error("encrypted with another DATA_KEY");
      const decipher = createDecipheriv("aes-256-gcm", found.key, part(ID, IV)).setAAD(Buffer.from(place)).setAuthTag(part(ID + IV, TAG));
      return Buffer.concat([decipher.update(part(ID + IV + TAG)), decipher.final()]);
    },
  };
}

/** The same store, but what reaches the disk is encrypted. Photos saved before there was a key still open. */
export const sealedStore = (store: ImageStore, vault: Vault): ImageStore => ({
  put: (key, data) => store.put(key, vault.seal(data, key)),
  async get(key) { const data = await store.get(key); return isSealed(data) ? vault.open(data, key) : data; },
  removeAll: (prefix) => store.removeAll(prefix),
});
