import process, { type ChildProcess } from "process";

// The NSH notification API exposes only a press. Use a single session-bus
// connection on Linux where the desktop also reports actions and dismissals.
// The JS is fixed. Titles, images and actions cross stdin as JSON, never argv.
export const notificationBridge = String.raw`
const {Gio,GLib,GdkPixbuf}=imports.gi;
const bus=Gio.DBus.session, name='org.freedesktop.Notifications', path='/org/freedesktop/Notifications';
let Input;
try{Input=imports.gi.GioUnix.InputStream}catch{Input=Gio.UnixInputStream}
const input=new Gio.DataInputStream({base_stream:new Input({fd:0,close_fd:false})});
const loop=new GLib.MainLoop(null,false),ids=new Map(),icons=new Map();
let cachedCaps=null;
function invoke(method,values) {return bus.call_sync(name,path,name,method,values,null,0,2500,null).deepUnpack()[0]}
function capabilities(){if(!cachedCaps)cachedCaps=invoke('GetCapabilities',null);return cachedCaps}
function result(id,event){print(JSON.stringify({id,event}))}
function close(id){
 for(const [n,key] of ids)if(id===key){
 ids.delete(n);
 try{invoke('CloseNotification',new GLib.Variant('(u)',[n]))}catch{}
 }
}
function icon(raw){
 const hit=icons.get(raw);
 if(hit){icons.delete(raw);icons.set(raw,hit);return hit}
 const loader=GdkPixbuf.PixbufLoader.new();
 loader.connect('size-prepared',(_,w,h)=>{if(w>64||h>64){const ratio=64/Math.max(w,h);loader.set_size(Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio)))}});
 loader.write(GLib.base64_decode(raw));loader.close();
 const pic=loader.get_pixbuf();
 const v=new GLib.Variant('(iiibiiay)',[pic.width,pic.height,pic.rowstride,pic.has_alpha,8,pic.n_channels,pic.get_pixels()]);
 if(icons.size>=16)icons.delete(icons.keys().next().value);
 icons.set(raw,v);
 return v;
}
bus.signal_subscribe(name,name,null,path,null,0,(_,sender,p,i,sig,args)=>{
 const [n,action]=args.deepUnpack(); const key=ids.get(n); if(!key)return;
 if(sig==='NotificationClosed'){ids.delete(n);result(key,'close')}
 if(sig==='ActionInvoked'&&(action==='default'||action==='reply')){
 result(key,action);close(key)
 }
});
function read(){
 input.read_line_async(0,null,(s,r)=>{
 const line=s.read_line_finish_utf8(r)[0];
 if(!line){for(const key of [...ids.values()])close(key);loop.quit();return}
 const a=JSON.parse(line);read();
 if(a.close){close(a.id);return}
 try{
 const caps=capabilities();
 if(!caps.includes('actions'))throw Error('no actions');
 const actions=['default',a.open];
 if(a.reply)actions.push('reply',a.reply);
 const hints={'desktop-entry':new GLib.Variant('s',a.app)};
 if(a.icon)try{hints['image-data']=icon(a.icon)}catch{}
 const body=caps.includes('body-markup')?GLib.markup_escape_text(a.body,-1):a.body;
 const n=invoke('Notify',new GLib.Variant('(susssasa{sv}i)',['Rocket Chat NSH',0,a.app,a.title,body,actions,hints,-1]));
 if(!n)throw Error('missing id');
 ids.set(n,a.id);result(a.id,'shown');
 }catch{cachedCaps=null;result(a.id,'failed')}
 })
}
read();loop.run();
`;

const BASE64_BODY_RE = /^[a-zA-Z0-9+/]+={0,2}$/;
const GIF_MAGIC_RE = /^47494638(37|39)61/;
const notificationIconCache = new Map<string, string>();
const MAX_NOTIFICATION_ICON_CACHE = 32;

export function notificationIcon(value: string) {
  if (!value || value.length > 350000) {
    return "";
  }

  const cached = notificationIconCache.get(value);
  if (cached !== undefined) {
    notificationIconCache.delete(value);
    notificationIconCache.set(value, cached);
    return cached;
  }

  let kind: "png" | "jpeg" | "gif" | "" = "";
  let prefixLen = 0;

  if (value.startsWith("data:image/png;base64,")) {
    kind = "png";
    prefixLen = 22;
  } else if (value.startsWith("data:image/jpeg;base64,")) {
    kind = "jpeg";
    prefixLen = 23;
  } else if (value.startsWith("data:image/gif;base64,")) {
    kind = "gif";
    prefixLen = 22;
  } else {
    return "";
  }

  const raw = value.slice(prefixLen);
  if (!raw || !BASE64_BODY_RE.test(raw)) {
    return "";
  }

  const pad = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
  const byteLen = Math.floor(((raw.length - pad) * 3) / 4);

  if (byteLen < 16 || byteLen > 256 * 1024) {
    return "";
  }

  const header = Buffer.from(raw.slice(0, 12), "base64").subarray(0, 8).toString("hex");

  if (
    kind === "png"
      ? header !== "89504e470d0a1a0a"
      : kind === "gif"
        ? !GIF_MAGIC_RE.test(header)
        : !header.startsWith("ffd8ff")
  ) {
    return "";
  }

  if (notificationIconCache.size >= MAX_NOTIFICATION_ICON_CACHE) {
    const oldest = notificationIconCache.keys().next().value;
    if (oldest !== undefined) {
      notificationIconCache.delete(oldest);
    }
  }

  notificationIconCache.set(value, raw);
  return raw;
}

type Event = "default" | "reply" | "close";
type Alert = {
  id: string;
  title: string;
  body: string;
  app: string;
  open: string;
  reply: string;
  icon: string;
};

export function desktopAlerts(onEvent: (id: string, event: Event) => void) {
  const active = new Set<string>();
  const requests = new Map<string, (ok: boolean) => void>();
  let child: ChildProcess | undefined;
  let unavailable = false;
  let timer: number | undefined;

  function idle() {
    clearTimeout(timer);
    if (!requests.size && !active.size && child) {
      timer = setTimeout(stop, 60_000);
    }
  }

  function stop() {
    const running = child;
    if (!running) {
      return;
    }

    child = undefined;
    clearTimeout(timer);
    timer = undefined;
    for (const resolve of requests.values()) {
      resolve(false);
    }

    requests.clear();
    active.clear();
    let exited = false;
    const killTimer = setTimeout(() => {
      if (!exited) {
        try {
          running.kill();
        } catch {
          /* Process already exited. */
        }
      }
    }, 250);
    running.on("exit", () => {
      exited = true;
      clearTimeout(killTimer);
    });

    try {
      running.end();
    } catch {
      clearTimeout(killTimer);
      try {
        running.kill();
      } catch {
        /* Process already exited. */
      }
    }
  }

  function start() {
    if (child) {
      return child;
    }

    const proc = process.spawn("/usr/bin/gjs", ["-c", notificationBridge], {
      stdin: "pipe",
      lines: true,
    });

    child = proc;
    proc.on("stdout", (line) => {
      if (child !== proc) {
        return;
      }

      try {
        const { id, event } = JSON.parse(line);
        const waiting = requests.get(id);

        if (waiting && (event === "shown" || event === "failed")) {
          if (event === "shown") {
            active.add(id);
          }

          waiting(event === "shown");
        }

        if (active.has(id) && (event === "default" || event === "reply" || event === "close")) {
          active.delete(id);
          onEvent(id, event);
        }

        idle();
      } catch {
        /* Ignore output outside the event protocol. */
      }
    });

    proc.on("exit", () => {
      if (child === proc) {
        clearTimeout(timer);
        timer = undefined;
        unavailable = true;
        child = undefined;
        for (const done of requests.values()) {
          done(false);
        }

        for (const id of active) {
          onEvent(id, "close");
        }

        active.clear();
      }

      try {
        proc.dispose();
      } catch {
        /* Already disposed. */
      }
    });

    return proc;
  }

  function close(id: string) {
    const known = active.delete(id) || requests.has(id);
    if (!known) {
      return false;
    }

    requests.get(id)?.(false);
    try {
      child?.write(JSON.stringify({ id, close: true }) + "\n");
    } catch {
      /* Already closed. */
    }

    idle();
    return true;
  }

  return {
    stop,
    close,
    available: () =>
      !unavailable &&
      process.platform === "linux" &&
      !!process.env.DBUS_SESSION_BUS_ADDRESS &&
      !!process.dataDir,
    show(a: Alert) {
      clearTimeout(timer);
      return new Promise<boolean>((resolve) => {
        requests.get(a.id)?.(false);
        const timeout = setTimeout(() => {
          close(a.id);
          resolve(false);
        }, 6000);
        requests.set(a.id, (ok) => {
          clearTimeout(timeout);
          requests.delete(a.id);
          resolve(ok);
        });

        try {
          start().write(JSON.stringify(a) + "\n");
        } catch (e) {
          if ((e as { code?: string })?.code !== "ERR_NSH_QUOTA_EXCEEDED") {
            unavailable = true;
            stop();
          }

          requests.get(a.id)?.(false);
          idle();
        }
      });
    },
  };
}

export type RingEvent = { rid: string; callId: string; uid: string; action: string };

export function decodeRing(value: unknown) {
  const item = value as { action?: string; params?: RingEvent };
  const p = item?.params;
  const action = item?.action;

  if (
    !p ||
    !action ||
    !["call", "ring", "canceled", "accepted", "confirmed", "join", "rejected", "end"].includes(
      action,
    ) ||
    ![p.callId, p.rid, p.uid].every((s) => typeof s === "string" && /^[\w.-]{1,160}$/.test(s))
  ) {
    return;
  }

  return { rid: p.rid, callId: p.callId, uid: p.uid, action };
}

export class Ringing<T extends { key: string }> {
  private entries = new Map<string, { w: T; call: RingEvent; timer: number }>();
  private pulse?: number;
  private dismissed = new Map<string, number>();

  constructor(
    private readonly attention: () => void,
    private readonly changed: (list: { w: T; call: RingEvent }[]) => void,
  ) {}

  update(w: T, event: RingEvent, self: string, allowed: boolean) {
    const key = JSON.stringify([w.key, event.rid, event.callId]);
    const now = Date.now();

    for (const [call, until] of this.dismissed) {
      if (until <= now) {
        this.dismissed.delete(call);
      }
    }

    const old = this.entries.get(key);
    if (old && old.w !== w) {
      return;
    }

    if (!["call", "ring"].includes(event.action)) {
      if (["join", "accepted", "rejected"].includes(event.action) && event.uid !== self) {
        return;
      }

      if (
        (event.action === "canceled" || event.action === "confirmed") &&
        old &&
        event.uid !== old.call.uid
      ) {
        return;
      }

      if (old) {
        this.dismiss(key);
      } else if (event.action === "end") {
        this.dismissed.delete(key);
      }

      return;
    }

    if (
      this.dismissed.has(key) ||
      !allowed ||
      event.uid === self ||
      (!old && this.entries.size >= 32) ||
      (old && old.call.uid !== event.uid)
    ) {
      return;
    }

    if (old) {
      clearTimeout(old.timer);
    }

    this.entries.set(key, { w, call: event, timer: setTimeout(() => this.remove(key), 35000) });
    if (!old) {
      this.sync();
    }
  }

  clear(w?: T, rid?: string, callId?: string) {
    for (const [k, item] of this.entries) {
      if (
        (!w || w === item.w) &&
        (!rid || rid === item.call.rid) &&
        (!callId || callId === item.call.callId)
      ) {
        if (callId) {
          this.dismiss(k);
        } else {
          this.remove(k);
        }
      }
    }

    if (!w) {
      this.dismissed.clear();
    }
  }

  private dismiss(key: string) {
    this.dismissed.set(key, Date.now() + 35000);
    if (this.dismissed.size > 128) {
      this.dismissed.delete(this.dismissed.keys().next().value!);
    }

    this.remove(key);
  }

  private remove(key: string) {
    const item = this.entries.get(key);
    if (!item) {
      return;
    }

    clearTimeout(item.timer);
    this.entries.delete(key);
    this.sync();
  }

  private sync() {
    if (this.entries.size && !this.pulse) {
      this.attention();
      this.pulse = setInterval(this.attention, 3000);
    }

    if (!this.entries.size) {
      clearInterval(this.pulse);
      this.pulse = undefined;
    }

    this.changed([...this.entries.values()].map(({ w, call }) => ({ w, call })));
  }
}
