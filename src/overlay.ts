import { cleanup, effect, signal } from "nsh";

interface DismissEntry {
  id: number;
  priority: number;
  dismiss: () => boolean;
}

let nextId = 0;
const stack: DismissEntry[] = [];
const dialogActive = signal(false);

function syncDialogs() {
  dialogActive.set(stack.some((entry) => entry.priority >= 20));
}

function remove(entry: DismissEntry) {
  const index = stack.indexOf(entry);

  if (index >= 0) {
    stack.splice(index, 1);
    syncDialogs();
  }
}

/**
 * Registers an Escape-dismissible overlay while `active()` is true.
 * Higher priority (e.g. 20+ for dialogs/lightboxes) always dismisses ahead of
 * lower priority (e.g. 10 for inline bars/popovers). Within the same priority,
 * the most recently opened overlay dismisses first (LIFO).
 */

export function useDismiss(active: () => boolean, onDismiss: () => void, priority = 20) {
  effect(() => {
    if (!active()) {
      return;
    }

    const entry: DismissEntry = {
      id: ++nextId,
      priority,
      dismiss: () => {
        if (!active()) {
          return false;
        }

        onDismiss();
        return true;
      },
    };

    stack.push(entry);
    syncDialogs();

    return () => remove(entry);
  });
}

/**
 * Registers a dismissible handler for the full lifetime of a mounted overlay/Dialog.
 */

export function useMountDismiss(onDismiss: () => void, priority = 20) {
  const entry: DismissEntry = {
    id: ++nextId,
    priority,
    dismiss: () => {
      onDismiss();
      return true;
    },
  };

  stack.push(entry);
  syncDialogs();

  cleanup(() => remove(entry));
}

export function dismissTopOverlay(): boolean {
  while (stack.length > 0) {
    let bestIdx = -1;

    for (let i = stack.length - 1; i >= 0; i--) {
      if (bestIdx === -1 || stack[i].priority > stack[bestIdx].priority) {
        bestIdx = i;
      }
    }

    if (bestIdx < 0) {
      return false;
    }

    const entry = stack[bestIdx];
    if (entry.dismiss()) {
      return true;
    }

    remove(entry);
  }

  return false;
}

export function hasOpenDialog(): boolean {
  return dialogActive();
}
