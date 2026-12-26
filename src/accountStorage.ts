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
  const result = (previous ? previous.then(run, run) : run()).catch(() => {});
  writes.set(key, result);
  void result.then(() => {
    if (writes.get(key) === result) {
      writes.delete(key);
    }
  });

  return result;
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
