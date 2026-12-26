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
const loop=new GLib.MainLoop(null,false),ids=new Map();
function invoke(method,values) {return bus.call_sync(name,path,name,method,values,null,0,2500,null).deepUnpack()[0]}
function result(id,event){print(JSON.stringify({id,event}))}
function close(id){
 for(const [n,key] of ids)if(id===key){
 ids.delete(n);
 try{invoke('CloseNotification',new GLib.Variant('(u)',[n]))}catch{}
 }
}
function icon(raw){
 const loader=GdkPixbuf.PixbufLoader.new();
 loader.connect('size-prepared',(_,w,h)=>{if(w>64||h>64){const ratio=64/Math.max(w,h);loader.set_size(Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio)))}});
 loader.write(GLib.base64_decode(raw));loader.close();
 const pic=loader.get_pixbuf();
 return new GLib.Variant('(iiibiiay)',[pic.width,pic.height,pic.rowstride,pic.has_alpha,8,pic.n_channels,pic.get_pixels()]);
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
 const caps=invoke('GetCapabilities',null);
 if(!caps.includes('actions'))throw Error('no actions');
 const actions=['default',a.open];
 if(a.reply)actions.push('reply',a.reply);
 const hints={'desktop-entry':new GLib.Variant('s',a.app)};
 if(a.icon)try{hints['image-data']=icon(a.icon)}catch{}
 const body=caps.includes('body-markup')?GLib.markup_escape_text(a.body,-1):a.body;
 const n=invoke('Notify',new GLib.Variant('(susssasa{sv}i)',['Rocket Chat NSH',0,a.app,a.title,body,actions,hints,-1]));
 if(!n)throw Error('missing id');
 ids.set(n,a.id);result(a.id,'shown');
 }catch{result(a.id,'failed')}
 })
}
read();loop.run();
`;

export function notificationIcon(value: string) {
  if (value.length > 350000) {
    return "";
  }

  const found = /^data:image\/(png|jpeg|gif);base64,([a-zA-Z0-9+/]+={0,2})$/.exec(value);

  if (!found) {
    return "";
  }

  const [, kind, raw] = found;
  const bytes = Buffer.from(raw, "base64");
  const signature = bytes.subarray(0, 8).toString("hex");

  if (bytes.length < 16 || bytes.length > 256 * 1024) {
    return "";
  }

  if (
    kind === "png"
      ? signature !== "89504e470d0a1a0a"
      : kind === "gif"
        ? !/^47494638(37|39)61/.test(signature)
        : !signature.startsWith("ffd8ff")
  ) {
    return "";
  }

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
      timer = setTimeout(stop, 1000);
    }
  }

  function stop() {
    const running = child;
    if (!running) {
      return;
    }

    child = undefined;
    clearTimeout(timer);
    for (const resolve of requests.values()) {
      resolve(false);
    }

    requests.clear();
    active.clear();
    try {
      running.end();
    } catch {
      running.kill();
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

      proc.dispose();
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
