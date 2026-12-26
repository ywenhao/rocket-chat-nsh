import { imageURL, validUploadName, type AttachmentFile } from "./images";
import { signal } from "nsh";
import { logEvent } from "./logger";

export type E2ECryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

export interface E2EJsonWebKey {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: string;
  n?: string;
  e?: string;
  p?: string;
  q?: string;
  dp?: string;
  dq?: string;
  qi?: string;
  k?: string;
  alg?: string;
  ext?: boolean;
  key_ops?: string[];
  use?: string;
}

export interface EncryptedContent {
  algorithm: "rc.v1.aes-sha2" | "rc.v2.aes-sha2";
  kid?: string;
  iv?: string;
  ciphertext: string;
}

export interface StoredKeyV2 {
  iv: string;
  ciphertext: string;
  salt: string;
  iterations: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(value, "base64");
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

async function deriveAesKey(
  passphrase: string,
  salt: string,
  iterations: number,
  algorithm: "AES-CBC" | "AES-GCM",
): Promise<E2ECryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(enc.encode(passphrase)),
    "PBKDF2",
    false,
    ["deriveBits"],
  );

  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: toArrayBuffer(enc.encode(salt)), iterations, hash: "SHA-256" },
    baseKey,
    256,
  );

  return crypto.subtle.importKey("raw", bits, { name: algorithm, length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function decryptPrivateKeyJwk(
  userId: string,
  storedPrivateKey: string,
  passphrase: string,
): Promise<E2EJsonWebKey> {
  const parsed: unknown = JSON.parse(storedPrivateKey);

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Unsupported E2EE private key format");
  }

  const obj = parsed as Record<string, unknown>;
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;
  let salt: string;
  let iterations: number;
  let alg: "AES-CBC" | "AES-GCM";

  if (typeof obj.$binary === "string") {
    const raw = fromBase64(obj.$binary);
    if (raw.byteLength < 17) {
      throw new Error("Invalid v1 E2EE private key");
    }

    iv = toArrayBuffer(raw.slice(0, 16));
    ciphertext = toArrayBuffer(raw.slice(16));
    salt = userId;
    iterations = 1000;
    alg = "AES-CBC";
  } else if (
    typeof obj.iv === "string" &&
    typeof obj.ciphertext === "string" &&
    typeof obj.salt === "string" &&
    typeof obj.iterations === "number"
  ) {
    iv = fromBase64(obj.iv);
    ciphertext = fromBase64(obj.ciphertext);
    salt = obj.salt;
    iterations = obj.iterations;
    if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1_000_000) {
      throw new Error("Invalid E2EE PBKDF2 iteration count");
    }

    if (iv.byteLength !== 12) {
      throw new Error("Invalid E2EE IV length");
    }

    alg = "AES-GCM";
  } else {
    throw new Error("Unsupported E2EE private key format");
  }

  const key = await deriveAesKey(passphrase, salt, iterations, alg);
  const plain = await crypto.subtle.decrypt({ name: alg, iv }, key, ciphertext);
  const jwk: unknown = JSON.parse(dec.decode(new Uint8Array(plain)));

  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) {
    throw new Error("Invalid E2EE private key");
  }

  return jwk as E2EJsonWebKey;
}

export async function encryptPrivateKeyJwk(
  userId: string,
  privateJwk: E2EJsonWebKey,
  passphrase: string,
): Promise<StoredKeyV2> {
  // Rocket.Chat 9.1 Keychain.encryptKey writes a fresh v2 salt for each save.
  const salt = `v2:${userId}:${crypto.randomUUID()}`;
  const iterations = 100_000;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, iterations, "AES-GCM");
  const plaintext = toArrayBuffer(enc.encode(JSON.stringify(privateJwk)));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);

  return { iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(cipher)), salt, iterations };
}

export async function generateUserKeyPair(): Promise<{
  publicKey: E2ECryptoKey;
  privateKey: E2ECryptoKey;
  publicJwk: E2EJsonWebKey;
  privateJwk: E2EJsonWebKey;
}> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },

    true,
    ["encrypt", "decrypt"],
  );

  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);

  return { publicKey: pair.publicKey, privateKey: pair.privateKey, publicJwk, privateJwk };
}

export async function generateRoomSessionKey(): Promise<{
  key: E2ECryptoKey;
  jwkString: string;
  keyId: string;
}> {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
    "encrypt",
    "decrypt",
  ]);

  const jwk = await crypto.subtle.exportKey("jwk", key);

  return { key, jwkString: JSON.stringify(jwk), keyId: crypto.randomUUID() };
}

const rsaCipherBase64Len = 344;

export async function wrapRoomKeyForPublicKey(
  publicJwkString: string,
  keyId: string,
  roomKeyJwkString: string,
): Promise<string> {
  const pubJwk = JSON.parse(publicJwkString) as E2EJsonWebKey;
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    pubJwk,
    { name: "RSA-OAEP", hash: "SHA-256" },
    true,
    ["encrypt"],
  );

  const encrypted = await crypto.subtle.encrypt(
    { name: "RSA-OAEP" },
    publicKey,
    toArrayBuffer(enc.encode(roomKeyJwkString)),
  );

  return keyId + toBase64(new Uint8Array(encrypted));
}

export async function unwrapRoomKey(
  privateKey: E2ECryptoKey,
  prefixedGroupKey: string,
): Promise<{ keyId: string; key: E2ECryptoKey; jwkString: string }> {
  if (prefixedGroupKey.length <= rsaCipherBase64Len) {
    throw new Error("Invalid E2EE group key length");
  }

  const keyId = prefixedGroupKey.slice(0, -rsaCipherBase64Len);
  const encrypted = fromBase64(prefixedGroupKey.slice(-rsaCipherBase64Len));
  const decrypted = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKey, encrypted);
  const jwkString = dec.decode(new Uint8Array(decrypted));
  const parsedJwk: unknown = JSON.parse(jwkString);

  if (!parsedJwk || typeof parsedJwk !== "object" || Array.isArray(parsedJwk)) {
    throw new Error("Unsupported E2EE room key");
  }

  const jwk = parsedJwk as E2EJsonWebKey;

  // Rocket.Chat uses the same rc.v2 envelope for both room key algorithms.
  // Only the unwrapped JWK determines the cipher, including after rotation.
  if (jwk.alg !== "A256GCM" && jwk.alg !== "A128CBC") {
    throw new Error("Unsupported E2EE room key");
  }

  const algorithm =
    jwk.alg === "A256GCM" ? { name: "AES-GCM", length: 256 } : { name: "AES-CBC", length: 128 };
  const key = await crypto.subtle.importKey("jwk", jwk, algorithm, true, [
    "encrypt",
    "decrypt",
  ]);

  return { keyId, key, jwkString };
}

export async function encryptE2EContent(
  roomKey: E2ECryptoKey,
  keyId: string,
  text: string,
): Promise<EncryptedContent> {
  return encryptPayload(roomKey, keyId, { msg: text });
}

async function encryptPayload(
  roomKey: E2ECryptoKey,
  keyId: string,
  data: object,
): Promise<EncryptedContent> {
  const { name } = roomKey.algorithm;
  const iv = crypto.getRandomValues(new Uint8Array(name === "AES-GCM" ? 12 : 16));
  const payload = toArrayBuffer(enc.encode(JSON.stringify(data)));
  const cipher = await crypto.subtle.encrypt({ name, iv }, roomKey, payload);

  return {
    algorithm: "rc.v2.aes-sha2",
    kid: keyId,
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(cipher)),
  };
}

export async function decryptE2EContent(
  keysById: ReadonlyMap<string, E2ECryptoKey>,
  input: string | EncryptedContent,
): Promise<string | null> {
  const data = await decryptPayload(keysById, input);
  return data ? messageText(data) : null;
}

interface Payload {
  msg?: string;
  text?: string;
  files?: { _id: string; name: string; type: string; size: number }[];
  attachments?: {
    fileId: string;
    title: string;
    title_link: string;
    image_alt?: string;
    description?: string;
    encryption: { key: E2EJsonWebKey; iv: string };
    hashes: { sha256: string };
  }[];
}

function messageText(data: Payload) {
  return typeof data.msg === "string"
    ? data.msg
    : typeof data.text === "string"
      ? data.text
      : "";
}

async function decryptPayload(
  keysById: ReadonlyMap<string, E2ECryptoKey>,
  input: string | EncryptedContent,
): Promise<Payload | null> {
  let kid = "";
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;

  if (typeof input === "string") {
    input = { algorithm: "rc.v1.aes-sha2", ciphertext: input };
  }

  if (!input || typeof input !== "object") {
    return null;
  }

  if (
    input.algorithm === "rc.v2.aes-sha2" &&
    typeof input.kid === "string" &&
    input.kid &&
    typeof input.iv === "string" &&
    input.iv &&
    typeof input.ciphertext === "string" &&
    input.ciphertext
  ) {
    kid = input.kid;
    const key = keysById.get(kid);
    if (!key) {
      return null;
    }

    iv = fromBase64(input.iv);
    if (iv.length !== (key.algorithm.name === "AES-GCM" ? 12 : 16)) {
      return null;
    }

    ciphertext = fromBase64(input.ciphertext);
    const plain = await crypto.subtle.decrypt(
      { name: key.algorithm.name, iv },
      key,
      ciphertext,
    );
    const parsed = JSON.parse(dec.decode(new Uint8Array(plain))) as Payload;
    return parsed && typeof parsed === "object" ? parsed : null;
  } else if (
    input.algorithm === "rc.v1.aes-sha2" &&
    typeof input.ciphertext === "string" &&
    input.ciphertext.length >= 13
  ) {
    kid = input.ciphertext.slice(0, 12);
    const key = keysById.get(kid);
    if (!key) {
      return null;
    }

    const decoded = fromBase64(input.ciphertext.slice(12));
    if (decoded.byteLength < 17) {
      return null;
    }

    iv = decoded.subarray(0, 16);
    if (iv.length !== (key.algorithm.name === "AES-GCM" ? 12 : 16)) {
      return null;
    }

    ciphertext = decoded.subarray(16);
    const plain = await crypto.subtle.decrypt(
      { name: key.algorithm.name, iv },
      key,
      ciphertext,
    );
    const parsed = JSON.parse(dec.decode(new Uint8Array(plain))) as Payload;
    return parsed && typeof parsed === "object" ? parsed : null;
  } else {
    return null;
  }
}

export interface SealedFile extends AttachmentFile {
  fileId: string;
}

interface AttachmentSecret {
  roomKey: E2ECryptoKey;
  rid: string;
  url: string;
  key: E2EJsonWebKey;
  importedKey?: E2ECryptoKey;
  iv: string;
  hash: string;
}

async function sha256(buffer: ArrayBuffer) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", buffer)).toString("hex");
}

export function generateRecoveryPassphrase(): string {
  // 30 unambiguous Crockford-style base32 characters (6 groups of 5) = 150 bits of entropy.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(30));
  const groups: string[] = [];

  for (let i = 0; i < 6; i++) {
    let chunk = "";
    for (let j = 0; j < 5; j++) {
      chunk += alphabet[bytes[i * 5 + j] & 31];
    }

    groups.push(chunk);
  }

  return groups.join("-");
}

export class WorkspaceE2E {
  readonly state = signal<"locked" | "ready" | "uninitialized">("locked");
  private privateKey: E2ECryptoKey | null = null;
  private lockVersion = 0;
  private secrets = new WeakMap<SealedFile, AttachmentSecret>();
  publicJwkString = "";
  private roomKeys = new Map<
    string,
    {
      currentKeyId: string;
      currentKey: E2ECryptoKey;
      jwkString: string;
      allKeys: Map<string, E2ECryptoKey>;
      triedOldKeys: Set<string>;
      openedCache: Map<string, { text: string; sealed?: SealedFile[] }>;
    }
  >();

  constructor(private readonly workspaceName: string) {}

  isReady(): boolean {
    return this.state() === "ready" && this.privateKey !== null;
  }

  markHasServerKeys(hasKeys: boolean) {
    if (this.privateKey) {
      return;
    }

    this.state.set(hasKeys ? "locked" : "uninitialized");
  }

  async unlockWithKeys(
    userId: string,
    publicKeyStr: string,
    encryptedPrivateKeyStr: string,
    passphrase: string,
  ) {
    const version = this.lockVersion;
    const privateJwk = await decryptPrivateKeyJwk(userId, encryptedPrivateKeyStr, passphrase);
    const privateKey = await crypto.subtle.importKey(
      "jwk",
      privateJwk,
      { name: "RSA-OAEP", hash: "SHA-256" },
      true,
      ["decrypt"],
    );

    const parsedPublic: unknown = JSON.parse(publicKeyStr);

    if (
      !parsedPublic ||
      typeof parsedPublic !== "object" ||
      Array.isArray(parsedPublic) ||
      (parsedPublic as E2EJsonWebKey).kty !== "RSA" ||
      typeof (parsedPublic as E2EJsonWebKey).n !== "string" ||
      typeof (parsedPublic as E2EJsonWebKey).e !== "string" ||
      (parsedPublic as E2EJsonWebKey).n !== privateJwk.n ||
      (parsedPublic as E2EJsonWebKey).e !== privateJwk.e
    ) {
      throw new Error("Mismatched E2EE public key");
    }

    await crypto.subtle.importKey(
      "jwk",
      parsedPublic as E2EJsonWebKey,
      { name: "RSA-OAEP", hash: "SHA-256" },
      true,
      ["encrypt"],
    );

    if (this.lockVersion !== version) {
      return;
    }

    this.privateKey = privateKey;
    this.publicJwkString = publicKeyStr;
    this.state.set("ready");
    logEvent("info", "e2e", "Unlocked E2EE private key", this.workspaceName);
  }

  async prepareNewKeys(
    userId: string,
    passphrase: string,
  ): Promise<{ publicKey: string; privateKey: string; commit: () => void }> {
    const version = this.lockVersion;
    const pair = await generateUserKeyPair();
    const encryptedPrivate = await encryptPrivateKeyJwk(userId, pair.privateJwk, passphrase);
    const publicKey = JSON.stringify(pair.publicJwk);
    const privateKey = JSON.stringify(encryptedPrivate);

    return {
      publicKey,
      privateKey,
      commit: () => {
        if (this.lockVersion !== version) {
          return;
        }

        this.privateKey = pair.privateKey;
        this.publicJwkString = publicKey;
        this.state.set("ready");
        logEvent("info", "e2e", "Generated new E2EE key pair", this.workspaceName);
      },
    };
  }

  async initializeNewKeys(
    userId: string,
    passphrase: string,
  ): Promise<{ publicKey: string; privateKey: string }> {
    const prepared = await this.prepareNewKeys(userId, passphrase);
    prepared.commit();

    return { publicKey: prepared.publicKey, privateKey: prepared.privateKey };
  }

  async importRoomKey(
    rid: string,
    e2eKey: string,
    oldKeys?: { E2EKey?: string }[],
    expected?: string,
    valid = () => true,
    accept?: () => Promise<unknown>,
  ): Promise<boolean> {
    const owner = this.privateKey;
    if (!owner || !e2eKey) {
      return false;
    }

    try {
      const current = await unwrapRoomKey(owner, e2eKey);
      if (expected && current.keyId !== expected) {
        return false;
      }

      const map = new Map<string, E2ECryptoKey>([[current.keyId, current.key]]);
      const triedOldKeys = new Set<string>();
      const prior = this.roomKeys.get(rid);
      const toUnwrap: string[] = [];

      for (const old of oldKeys ?? []) {
        if (!old || typeof old.E2EKey !== "string" || !old.E2EKey) {
          continue;
        }

        const raw = old.E2EKey;
        if (triedOldKeys.has(raw) || prior?.triedOldKeys.has(raw)) {
          triedOldKeys.add(raw);
          continue;
        }

        triedOldKeys.add(raw);
        toUnwrap.push(raw);
      }

      if (toUnwrap.length) {
        const results = await Promise.all(
          toUnwrap.map((raw) => unwrapRoomKey(owner, raw).catch(() => null)),
        );

        for (const unwrapped of results) {
          if (unwrapped && !map.has(unwrapped.keyId)) {
            map.set(unwrapped.keyId, unwrapped.key);
          }
        }
      }

      if (this.privateKey !== owner || !valid()) {
        return false;
      }

      if (accept) {
        await accept();
      }

      if (this.privateKey !== owner || !valid()) {
        return false;
      }

      const existing = this.roomKeys.get(rid);

      if (existing) {
        for (const [id, key] of existing.allKeys) {
          if (!map.has(id)) {
            map.set(id, key);
          }
        }

        for (const raw of existing.triedOldKeys) {
          triedOldKeys.add(raw);
        }
      }

      this.roomKeys.set(rid, {
        currentKeyId: current.keyId,
        currentKey: current.key,
        jwkString: current.jwkString,
        allKeys: map,
        triedOldKeys,
        openedCache: new Map(),
      });

      return true;
    } catch {
      logEvent("warn", "e2e", "Failed to import room key", this.workspaceName);
      return false;
    }
  }

  async importOldRoomKeys(rid: string, oldKeys?: { E2EKey?: string }[]): Promise<boolean> {
    const owner = this.privateKey;
    const entry = this.roomKeys.get(rid);
    if (!owner || !entry || !oldKeys?.length) {
      return false;
    }

    const pending: string[] = [];

    for (const old of oldKeys) {
      if (
        !old ||
        typeof old.E2EKey !== "string" ||
        !old.E2EKey ||
        entry.triedOldKeys.has(old.E2EKey)
      ) {
        continue;
      }

      entry.triedOldKeys.add(old.E2EKey);
      pending.push(old.E2EKey);
    }

    if (!pending.length) {
      return false;
    }

    let added = false;
    const results = await Promise.all(
      pending.map((raw) => unwrapRoomKey(owner, raw).catch(() => null)),
    );

    if (this.privateKey !== owner || this.roomKeys.get(rid) !== entry) {
      return false;
    }

    for (const unwrapped of results) {
      if (unwrapped && !entry.allKeys.has(unwrapped.keyId)) {
        entry.allKeys.set(unwrapped.keyId, unwrapped.key);
        added = true;
      }
    }

    return added;
  }

  async prepareRoomKey(rid: string): Promise<{
    keyId: string;
    myWrappedKey: string;
    jwkString: string;
    commit: () => void;
  } | null> {
    const owner = this.privateKey;
    const publicKey = this.publicJwkString;
    if (!owner || !publicKey) {
      return null;
    }

    const generated = await generateRoomSessionKey();
    const myWrappedKey = await wrapRoomKeyForPublicKey(
      publicKey,
      generated.keyId,
      generated.jwkString,
    );

    if (this.privateKey !== owner) {
      return null;
    }

    return {
      keyId: generated.keyId,
      myWrappedKey,
      jwkString: generated.jwkString,
      commit: () => {
        if (this.privateKey !== owner) {
          return;
        }

        const existing = this.roomKeys.get(rid);
        const allKeys = new Map<string, E2ECryptoKey>([[generated.keyId, generated.key]]);
        const triedOldKeys = new Set<string>();

        if (existing) {
          for (const [id, key] of existing.allKeys) {
            if (!allKeys.has(id)) {
              allKeys.set(id, key);
            }
          }

          for (const raw of existing.triedOldKeys) {
            triedOldKeys.add(raw);
          }
        }

        this.roomKeys.set(rid, {
          currentKeyId: generated.keyId,
          currentKey: generated.key,
          jwkString: generated.jwkString,
          allKeys,
          triedOldKeys,
          openedCache: new Map(),
        });
      },
    };
  }

  async createRoomKey(
    rid: string,
  ): Promise<{ keyId: string; myWrappedKey: string; jwkString: string } | null> {
    const prepared = await this.prepareRoomKey(rid);
    if (!prepared) {
      return null;
    }

    prepared.commit();

    return {
      keyId: prepared.keyId,
      myWrappedKey: prepared.myWrappedKey,
      jwkString: prepared.jwkString,
    };
  }

  hasRoomKey(rid: string, expectedKeyId?: string): boolean {
    const entry = this.roomKeys.get(rid);
    if (!entry) {
      return false;
    }

    if (expectedKeyId && entry.currentKeyId !== expectedKeyId) {
      return false;
    }

    return true;
  }

  roomKeyExport(rid: string): { keyId: string; jwkString: string } | null {
    const entry = this.roomKeys.get(rid);
    return entry ? { keyId: entry.currentKeyId, jwkString: entry.jwkString } : null;
  }

  async encryptForRoom(rid: string, text: string): Promise<EncryptedContent | null> {
    const entry = this.roomKeys.get(rid);
    if (!entry) {
      return null;
    }

    const encrypted = await encryptE2EContent(entry.currentKey, entry.currentKeyId, text);
    return this.roomKeys.get(rid) === entry ? encrypted : null;
  }

  async decryptForRoom(
    rid: string,
    payload: string | EncryptedContent,
  ): Promise<string | null> {
    const entry = this.roomKeys.get(rid);
    if (!entry) {
      return null;
    }

    try {
      const text = await decryptE2EContent(entry.allKeys, payload);
      return this.roomKeys.get(rid) === entry ? text : null;
    } catch {
      return null;
    }
  }

  // Keep the attachment key in this account's memory only, never on the message object.
  async openMessage(rid: string, payload: string | EncryptedContent, base: string) {
    const entry = this.roomKeys.get(rid);
    if (!entry) {
      return null;
    }

    const cacheKey =
      typeof payload === "string"
        ? base + "\0v1\0" + payload
        : payload && typeof payload === "object"
          ? `${base}\0${payload.algorithm}\0${payload.kid ?? ""}\0${payload.iv ?? ""}\0${payload.ciphertext}`
          : "";

    if (cacheKey) {
      const cached = entry.openedCache.get(cacheKey);
      if (cached) {
        entry.openedCache.delete(cacheKey);
        entry.openedCache.set(cacheKey, cached);
        return cached;
      }
    }

    try {
      const data = await decryptPayload(entry.allKeys, payload);
      if (!data || this.roomKeys.get(rid) !== entry) {
        return null;
      }

      const sealed: SealedFile[] = [];

      if (Array.isArray(data.attachments) && Array.isArray(data.files)) {
        for (const item of data.attachments.slice(0, 20)) {
          const id = item?.fileId;

          if (
            typeof id !== "string" ||
            !/^[-\w]+$/.test(id) ||
            typeof item.title_link !== "string"
          ) {
            continue;
          }

          const url = imageURL(base, item.title_link);
          const file = data.files.find((f) => f?._id === id);
          const { key, iv } = item.encryption ?? {};
          const hash = item.hashes?.sha256;

          if (
            !file ||
            !url?.startsWith(base + "/file-upload/" + id + "/") ||
            typeof file.name !== "string" ||
            !validUploadName(file.name) ||
            file.name.length > 512 ||
            !Number.isSafeInteger(file.size) ||
            file.size <= 0 ||
            typeof file.type !== "string" ||
            key?.kty !== "oct" ||
            key.alg !== "A256CTR" ||
            typeof key.k !== "string" ||
            !/^[\w-]{43}$/.test(key.k) ||
            typeof iv !== "string" ||
            !/^[A-Za-z0-9+/]{22}==$/.test(iv) ||
            typeof hash !== "string" ||
            !/^([0-9a-f]{64})$/.test(hash) ||
            sealed.some((f) => f.fileId === id)
          ) {
            continue;
          }

          const desc = item.image_alt ?? item.description;
          const view: SealedFile = {
            fileId: id,
            title: file.name,
            url,
            type: file.type,
            size: file.size,
            description: typeof desc === "string" ? desc : undefined,
          };

          this.secrets.set(view, { roomKey: entry.currentKey, rid, url, key, iv, hash });
          sealed.push(view);
        }
      }

      const result = { text: messageText(data), sealed: sealed.length ? sealed : undefined };

      if (cacheKey) {
        if (entry.openedCache.size >= 200) {
          const oldest = entry.openedCache.keys().next().value;
          if (oldest !== undefined) {
            entry.openedCache.delete(oldest);
          }
        }

        entry.openedCache.set(cacheKey, result);
      }

      return result;
    } catch {
      return null;
    }
  }

  canOpenFile(rid: string, file: SealedFile) {
    const record = this.secrets.get(file);

    return (
      !!record &&
      record.rid === rid &&
      record.url === file.url &&
      this.roomKeys.get(rid)?.currentKey === record.roomKey
    );
  }

  async openFile(rid: string, file: SealedFile, bytes: Uint8Array) {
    const secret = this.secrets.get(file);
    if (!secret || !this.canOpenFile(rid, file) || bytes.length !== file.size) {
      return null;
    }

    try {
      const key =
        secret.importedKey ??
        (secret.importedKey = await crypto.subtle.importKey(
          "jwk",
          secret.key,
          { name: "AES-CTR" },
          false,
          ["decrypt"],
        ));

      const plain = await crypto.subtle.decrypt(
        { name: "AES-CTR", counter: fromBase64(secret.iv), length: 64 },
        key,
        toArrayBuffer(bytes),
      );

      const ok = (await sha256(plain)) === secret.hash;
      const result = new Uint8Array(plain);
      if (ok && this.canOpenFile(rid, file)) {
        return result;
      }

      result.fill(0);
    } catch {
      /* Invalid metadata or a stale key must never yield bytes. */
    }

    return null;
  }

  async prepareFile(rid: string, source: File, name: string, caption: string) {
    const entry = this.roomKeys.get(rid);
    if (!entry || !validUploadName(name)) {
      return null;
    }

    const valid = () => this.roomKeys.get(rid) === entry;
    const seal = (data: object) => encryptPayload(entry.currentKey, entry.currentKeyId, data);
    const bytes = await source.arrayBuffer();
    const counter = toArrayBuffer(crypto.getRandomValues(new Uint8Array(16)));
    const key = await crypto.subtle.generateKey({ name: "AES-CTR", length: 256 }, true, [
      "encrypt",
      "decrypt",
    ]);

    const [cipher, hashHex] = await Promise.all([
      crypto.subtle.encrypt({ name: "AES-CTR", counter, length: 64 }, key, bytes),
      sha256(bytes),
    ]);

    const hashes = { sha256: hashHex };
    new Uint8Array(bytes).fill(0);
    const encryption = {
      key: await crypto.subtle.exportKey("jwk", key),
      iv: toBase64(counter),
    };

    const type = source.type;
    const size = source.size;
    const typeGroup = type.split("/")[0];
    const format = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
    const raw = { name, type, typeGroup, encryption, hashes };
    const content = await seal(raw);
    const file = new File([cipher], await sha256(toArrayBuffer(enc.encode(name)).buffer));
    if (!valid()) {
      return null;
    }

    return {
      file,
      content,
      valid,
      async confirm(id: string, url: string, msg: string, tmid?: string) {
        const descriptor = { _id: id, name, type, size, format };
        const media = ["image", "video", "audio"].includes(typeGroup)
          ? {
              [typeGroup + "_url"]: url,
              [typeGroup + "_type"]: type,
              [typeGroup + "_size"]: size,
            }
          : { size, format };
        const attachment = {
          fileId: id,
          title: name,
          type: "file",
          title_link: url,
          title_link_download: true,
          encryption,
          hashes,
          ...media,
          ...(caption
            ? typeGroup === "image"
              ? { image_alt: caption }
              : { description: caption }
            : {}),
        };

        const body = await seal({
          msg,
          file: descriptor,
          files: [descriptor],
          attachments: [attachment],
        });

        const fileContent = await seal(raw);
        if (!valid()) {
          return null;
        }

        return { tmid, t: "e2e", msg: "", content: body, fileContent };
      },
    };
  }

  forgetRoom(rid: string) {
    this.roomKeys.delete(rid);
  }

  lock() {
    ++this.lockVersion;
    this.secrets = new WeakMap();
    this.privateKey = null;
    this.publicJwkString = "";
    this.roomKeys.clear();
    if (this.state() === "ready") {
      this.state.set("locked");
    }
  }
}
