import { Storage } from "nsh";

// Keep per-account operations in order, including a sign-out followed by immediate re-login,
// while coalescing superseded pending writes for the same key.
const writes = new Map<string, Promise<void>>();
const latestPending = new Map<string, { value: string | null; version: number }>();
let writeSeq = 0;

export function writeAccountData(key: string, value: string | null) {
  const version = ++writeSeq;
  latestPending.set(key, { value, version });

  const run = async () => {
    const pending = latestPending.get(key);
    if (!pending || pending.version !== version) {
      return;
    }

    latestPending.delete(key);

    if (pending.value === null) {
      await Storage.removeItem(key);
    } else {
      await Storage.setItem(key, pending.value);
    }
  };

  const previous = writes.get(key);
  const raw = previous ? previous.then(run, run) : run();
  const settled = raw.catch(() => {});
  writes.set(key, settled);
  void settled.then(() => {
    if (writes.get(key) === settled) {
      writes.delete(key);
    }
  });

  return raw;
}

export async function readAccountData(key: string) {
  await writes.get(key);
  return Storage.getItem(key);
}

export async function flushAccountData() {
  while (writes.size) {
    await Promise.all(writes.values());
  }
}
