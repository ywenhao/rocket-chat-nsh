// Test entry only. Route the two DDP calls through nsh/test's network stubs
// so the real connection, provider discovery and result routing all run.
import "../App";

class SearchSocket {
  readyState = 1;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;

  constructor() {
    queueMicrotask(() => this.onopen?.());
  }

  private deliver(frame: object) {
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify(frame) }));
  }

  send(data: string) {
    const { msg, method, id, params } = JSON.parse(data);
    if (msg === "connect") {
      this.deliver({ msg: "connected" });
    }

    if (method === "login") {
      this.deliver({ msg: "result", id, result: { id: "me" } });
    }

    if (method !== "rocketchatSearch.getProvider" && method !== "rocketchatSearch.search") {
      return;
    }

    void fetch("https://ddp.invalid/" + method, {
      method: "POST",
      body: JSON.stringify(params),
    })
      .then((r) => r.json())
      .then((result) => this.deliver({ msg: "result", id, result }))
      .catch(() => this.deliver({ msg: "result", id, error: { error: 503 } }));
  }

  close() {
    this.readyState = 3;
  }
}

Reflect.set(globalThis, "WebSocket", SearchSocket);
