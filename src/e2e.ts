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

export interface StoredKeyV1 {
  $binary: string;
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
  return Buffer.from(bytes).toString("base64");
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const buf = Buffer.from(value, "base64");
  const out = new Uint8Array(new ArrayBuffer(buf.byteLength));
  out.set(buf);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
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
  const parsed = JSON.parse(storedPrivateKey) as Record<string, unknown>;
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;
  let salt: string;
  let iterations: number;

  if (typeof parsed.$binary === "string") {
    const raw = fromBase64(parsed.$binary);
    if (raw.byteLength < 17) throw new Error("Invalid v1 E2EE private key");
    iv = toArrayBuffer(raw.slice(0, 16));
    ciphertext = toArrayBuffer(raw.slice(16));
    salt = userId;
    iterations = 1000;
  } else if (
    typeof parsed.iv === "string" &&
    typeof parsed.ciphertext === "string" &&
    typeof parsed.salt === "string" &&
    typeof parsed.iterations === "number"
  ) {
    iv = fromBase64(parsed.iv);
    ciphertext = fromBase64(parsed.ciphertext);
    salt = parsed.salt;
    iterations = parsed.iterations;
    if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1_000_000) {
      throw new Error("Invalid E2EE PBKDF2 iteration count");
    }
    if (iv.byteLength !== 12 && iv.byteLength !== 16) {
      throw new Error("Invalid E2EE IV length");
    }
  } else {
    throw new Error("Unsupported E2EE private key format");
  }

  const alg: "AES-CBC" | "AES-GCM" = iv.byteLength === 16 ? "AES-CBC" : "AES-GCM";
  const key = await deriveAesKey(passphrase, salt, iterations, alg);
  const plain = await crypto.subtle.decrypt({ name: alg, iv }, key, ciphertext);
  return JSON.parse(dec.decode(new Uint8Array(plain))) as E2EJsonWebKey;
}

export async function encryptPrivateKeyJwk(
  userId: string,
  privateJwk: E2EJsonWebKey,
  passphrase: string,
): Promise<StoredKeyV1> {
  // Emit Rocket.Chat's standard EJSON $binary format (AES-256-CBC, PBKDF2 SHA-256, 1000 iterations, salt=userId)
  // so keys created here are interoperable with official Rocket.Chat web, desktop, and mobile clients.
  const iv = toArrayBuffer(crypto.getRandomValues(new Uint8Array(16)));
  const key = await deriveAesKey(passphrase, userId, 1000, "AES-CBC");
  const plaintext = toArrayBuffer(enc.encode(JSON.stringify(privateJwk)));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, key, plaintext));
  const combined = new Uint8Array(16 + cipher.byteLength);
  combined.set(iv, 0);
  combined.set(cipher, 16);
  return { $binary: toBase64(combined) };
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
  const key = await crypto.subtle.generateKey({ name: "AES-CBC", length: 128 }, true, ["encrypt", "decrypt"]);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  const jwkString = JSON.stringify(jwk);
  const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(enc.encode(jwkString)));
  const keyId = toBase64(new Uint8Array(digest)).slice(0, 12);
  return { key, jwkString, keyId };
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
  if (prefixedGroupKey.length < rsaCipherBase64Len) {
    throw new Error("Invalid E2EE group key length");
  }
  const keyId = prefixedGroupKey.slice(0, -rsaCipherBase64Len);
  const encrypted = fromBase64(prefixedGroupKey.slice(-rsaCipherBase64Len));
  const decrypted = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, privateKey, encrypted);
  const jwkString = dec.decode(new Uint8Array(decrypted));
  const jwk = JSON.parse(jwkString) as E2EJsonWebKey;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "AES-CBC" }, true, ["encrypt", "decrypt"]);
  return { keyId, key, jwkString };
}

export async function encryptE2EContent(
  roomKey: E2ECryptoKey,
  keyId: string,
  text: string,
): Promise<EncryptedContent> {
  return encryptPayload(roomKey, keyId, { msg: text });
}
async function encryptPayload(roomKey: E2ECryptoKey, keyId: string, data: object): Promise<EncryptedContent> {
  const iv = toArrayBuffer(crypto.getRandomValues(new Uint8Array(16)));
  const payload = toArrayBuffer(enc.encode(JSON.stringify(data)));
  const cipher = await crypto.subtle.encrypt({ name: "AES-CBC", iv }, roomKey, payload);
  return {
    algorithm: "rc.v2.aes-sha2",
    kid: keyId,
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(cipher)),
  };
}

export async function decryptE2EContent(
  keysById: ReadonlyMap<string, E2ECryptoKey>,
  fallbackKey: E2ECryptoKey | undefined,
  input: string | EncryptedContent,
): Promise<string | null> {
  const data = await decryptPayload(keysById, fallbackKey, input);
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
  return typeof data.msg === "string" ? data.msg : typeof data.text === "string" ? data.text : "";
}
async function decryptPayload(
  keysById: ReadonlyMap<string, E2ECryptoKey>,
  fallbackKey: E2ECryptoKey | undefined,
  input: string | EncryptedContent,
): Promise<Payload | null> {
  let kid = "";
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;

  if (typeof input === "string") {
    if (input.length < 13) return null;
    kid = input.slice(0, 12);
    const decoded = fromBase64(input.slice(12));
    if (decoded.byteLength < 17) return null;
    iv = toArrayBuffer(decoded.slice(0, 16));
    ciphertext = toArrayBuffer(decoded.slice(16));
  } else if (input.algorithm === "rc.v2.aes-sha2" && input.iv && input.ciphertext) {
    kid = input.kid ?? "";
    iv = fromBase64(input.iv);
    ciphertext = fromBase64(input.ciphertext);
  } else if (input.algorithm === "rc.v1.aes-sha2" && input.ciphertext.length >= 13) {
    kid = input.ciphertext.slice(0, 12);
    const decoded = fromBase64(input.ciphertext.slice(12));
    if (decoded.byteLength < 17) return null;
    iv = toArrayBuffer(decoded.slice(0, 16));
    ciphertext = toArrayBuffer(decoded.slice(16));
  } else {
    return null;
  }

  const key = kid ? keysById.get(kid) : fallbackKey;
  if (!key) return null;
  const plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, key, ciphertext);
  const parsed = JSON.parse(dec.decode(new Uint8Array(plain))) as Payload;
  return parsed && typeof parsed === "object" ? parsed : null;
}

export interface SealedFile extends AttachmentFile {
  fileId: string;
}
interface AttachmentSecret {
  roomKey: E2ECryptoKey;
  rid: string;
  url: string;
  key: E2EJsonWebKey;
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
    { currentKeyId: string; currentKey: E2ECryptoKey; jwkString: string; allKeys: Map<string, E2ECryptoKey> }
  >();

  constructor(private readonly workspaceName: string) {}

  isReady(): boolean {
    return this.state() === "ready" && this.privateKey !== null;
  }

  markHasServerKeys(hasKeys: boolean) {
    if (this.privateKey) return;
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
    if (this.lockVersion !== version) return;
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
        if (this.lockVersion !== version) return;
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
    if (!owner || !e2eKey) return false;
    try {
      const current = await unwrapRoomKey(owner, e2eKey);
      if (expected && current.keyId !== expected) return false;
      const map = new Map<string, E2ECryptoKey>([[current.keyId, current.key]]);
      for (const old of oldKeys ?? []) {
        if (!old.E2EKey) continue;
        try {
          const unwrapped = await unwrapRoomKey(owner, old.E2EKey);
          if (!map.has(unwrapped.keyId)) map.set(unwrapped.keyId, unwrapped.key);
        } catch {
          // ignore undecipherable historical keys
        }
      }
      if (this.privateKey !== owner || !valid()) return false;
      if (accept) await accept();
      if (this.privateKey !== owner || !valid()) return false;
      this.roomKeys.set(rid, {
        currentKeyId: current.keyId,
        currentKey: current.key,
        jwkString: current.jwkString,
        allKeys: map,
      });
      return true;
    } catch {
      logEvent("warn", "e2e", "Failed to import room key", this.workspaceName);
      return false;
    }
  }

  async prepareRoomKey(
    rid: string,
  ): Promise<{ keyId: string; myWrappedKey: string; jwkString: string; commit: () => void } | null> {
    const owner = this.privateKey;
    const publicKey = this.publicJwkString;
    if (!owner || !publicKey) return null;
    const generated = await generateRoomSessionKey();
    const myWrappedKey = await wrapRoomKeyForPublicKey(publicKey, generated.keyId, generated.jwkString);
    if (this.privateKey !== owner) return null;
    return {
      keyId: generated.keyId,
      myWrappedKey,
      jwkString: generated.jwkString,
      commit: () => {
        if (this.privateKey !== owner) return;
        this.roomKeys.set(rid, {
          currentKeyId: generated.keyId,
          currentKey: generated.key,
          jwkString: generated.jwkString,
          allKeys: new Map([[generated.keyId, generated.key]]),
        });
      },
    };
  }

  async createRoomKey(
    rid: string,
  ): Promise<{ keyId: string; myWrappedKey: string; jwkString: string } | null> {
    const prepared = await this.prepareRoomKey(rid);
    if (!prepared) return null;
    prepared.commit();
    return {
      keyId: prepared.keyId,
      myWrappedKey: prepared.myWrappedKey,
      jwkString: prepared.jwkString,
    };
  }

  hasRoomKey(rid: string, expectedKeyId?: string): boolean {
    const entry = this.roomKeys.get(rid);
    if (!entry) return false;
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
    if (!entry) return null;
    const encrypted = await encryptE2EContent(entry.currentKey, entry.currentKeyId, text);
    return this.roomKeys.get(rid) === entry ? encrypted : null;
  }

  async decryptForRoom(rid: string, payload: string | EncryptedContent): Promise<string | null> {
    const entry = this.roomKeys.get(rid);
    if (!entry) return null;
    try {
      const text = await decryptE2EContent(entry.allKeys, entry.currentKey, payload);
      return this.roomKeys.get(rid) === entry ? text : null;
    } catch {
      return null;
    }
  }

  // Keep the attachment key in this account's memory only, never on the message object.
  async openMessage(rid: string, payload: string | EncryptedContent, base: string) {
    const entry = this.roomKeys.get(rid);
    if (!entry) return null;
    try {
      const data = await decryptPayload(entry.allKeys, entry.currentKey, payload);
      if (!data || this.roomKeys.get(rid) !== entry) return null;
      const sealed: SealedFile[] = [];
      if (Array.isArray(data.attachments) && Array.isArray(data.files)) {
        for (const item of data.attachments.slice(0, 20)) {
          const id = item?.fileId;
          if (typeof id !== "string" || !/^[-\w]+$/.test(id) || typeof item.title_link !== "string") continue;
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
          )
            continue;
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
      return { text: messageText(data), sealed: sealed.length ? sealed : undefined };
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
    if (!secret || !this.canOpenFile(rid, file) || bytes.length !== file.size) return null;
    try {
      const key = await crypto.subtle.importKey("jwk", secret.key, { name: "AES-CTR" }, false, ["decrypt"]);
      const plain = await crypto.subtle.decrypt(
        { name: "AES-CTR", counter: fromBase64(secret.iv), length: 64 },
        key,
        toArrayBuffer(bytes),
      );
      const ok = (await sha256(plain)) === secret.hash;
      const result = new Uint8Array(plain);
      if (ok && this.canOpenFile(rid, file)) return result;
      result.fill(0);
    } catch {
      /* Invalid metadata or a stale key must never yield bytes. */
    }
    return null;
  }

  async prepareFile(rid: string, source: File, name: string, caption: string) {
    const entry = this.roomKeys.get(rid);
    if (!entry || !validUploadName(name)) return null;
    const valid = () => this.roomKeys.get(rid) === entry;
    const seal = (data: object) => encryptPayload(entry.currentKey, entry.currentKeyId, data);
    const bytes = await source.arrayBuffer();
    const counter = toArrayBuffer(crypto.getRandomValues(new Uint8Array(16)));
    const key = await crypto.subtle.generateKey({ name: "AES-CTR", length: 256 }, true, [
      "encrypt",
      "decrypt",
    ]);
    const cipher = await crypto.subtle.encrypt({ name: "AES-CTR", counter, length: 64 }, key, bytes);
    const hashes = { sha256: await sha256(bytes) };
    new Uint8Array(bytes).fill(0);
    const encryption = { key: await crypto.subtle.exportKey("jwk", key), iv: toBase64(counter) };
    const type = source.type,
      size = source.size,
      typeGroup = type.split("/")[0];
    const format = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
    const raw = { name, type, typeGroup, encryption, hashes };
    const content = await seal(raw);
    const file = new File([cipher], await sha256(toArrayBuffer(enc.encode(name)).buffer));
    if (!valid()) return null;
    return {
      file,
      content,
      valid,
      async confirm(id: string, url: string, msg: string, tmid?: string) {
        const descriptor = { _id: id, name, type, size, format };
        const media = ["image", "video", "audio"].includes(typeGroup)
          ? { [typeGroup + "_url"]: url, [typeGroup + "_type"]: type, [typeGroup + "_size"]: size }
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
          ...(caption ? (typeGroup === "image" ? { image_alt: caption } : { description: caption }) : {}),
        };
        const body = await seal({ msg, file: descriptor, files: [descriptor], attachments: [attachment] });
        const fileContent = await seal(raw);
        if (!valid()) return null;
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
    if (this.state() === "ready") this.state.set("locked");
  }
}
