import { Storage } from "nsh";

// Keep per-account operations in order, including a sign-out followed by immediate re-login.
const writes = new Map<string, Promise<void>>();

export function writeAccountData(key: string, value: string | null) {
  const run = async () => {
    if (value === null) {
      await Storage.removeItem(key);
    } else {
      await Storage.setItem(key, value);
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
