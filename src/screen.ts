import process from "process";

export type DisplaySource = {
  kind: "screen" | "window";
  id: string;
  name: string;
  bounds?: [number, number, number, number];
};
export function pickerKind(env: Record<string, string>) {
  return env.XDG_SESSION_TYPE?.toLowerCase() === "x11" && !env.WAYLAND_DISPLAY && !!env.DISPLAY
    ? "x11"
    : "portal";
}
export function monitors(text: string): DisplaySource[] {
  const result: DisplaySource[] = [];
  for (const line of text.split("\n")) {
    const m = /^\s*\d+:\s+[+*]*([^\s]+)\s+(\d+)(?:\/\d+)?x(\d+)(?:\/\d+)?\+(\d+)\+(\d+)/.exec(line);
    if (!m) continue;
    const [width, height, x, y] = m.slice(2).map(Number);
    if (width < 2 || height < 2 || width + x > 65535 || height + y > 65535) continue;
    result.push({ kind: "screen", id: m[1], name: m[1], bounds: [x, y, x + width - 1, y + height - 1] });
  }
  return result;
}
export function windowIds(text: string) {
  return [...new Set(text.match(/0x[a-fA-F0-9]{1,8}\b/g) ?? [])]
    .filter((s) => Number(s) > 0)
    .reverse()
    .slice(0, 100);
}
async function enumerate(kind: DisplaySource["kind"]) {
  const run = async (tool: string, args: string[]) => {
    const r = await process.run(tool, args, { timeoutMs: 2500 });
    if (r.code !== 0) throw Error("source gone");
    return r.stdout;
  };
  if (kind === "screen") return monitors(await run("/usr/bin/xrandr", ["--listactivemonitors"]));
  const ids = windowIds(
    await run("/usr/bin/xprop", ["-root", "_NET_CLIENT_LIST_STACKING", "_NET_CLIENT_LIST"]),
  );
  const list: DisplaySource[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        const names = await run("/usr/bin/xprop", [
          "-id",
          id,
          "_NET_WM_NAME",
          "WM_NAME",
          "_NET_WM_WINDOW_TYPE",
          "_NET_WM_STATE",
        ]).catch(() => "");
        if (/_NET_WM_WINDOW_TYPE_(DOCK|DESKTOP)|_NET_WM_STATE_HIDDEN/.test(names)) return;
        const name = /^(?:_NET_WM_NAME|WM_NAME).*?= "(.+)"$/m.exec(names)?.[1].trim().slice(0, 150);
        if (name) list.push({ kind: "window", id, name });
      }),
    );
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}
export class SourceList {
  private values = new Map<string, { at: number; items: DisplaySource[] }>();
  private pending = new Map<string, Promise<DisplaySource[]>>();
  private serial = Promise.resolve();
  private disposed = false;
  constructor(
    private readonly read = enumerate,
    private readonly now = () => Date.now(),
  ) {}
  list(kind: DisplaySource["kind"], verify = false) {
    const pending = this.pending.get(kind);
    if (pending) return pending;
    const old = this.values.get(kind);
    if (old && !verify && this.now() - old.at < 4000) return Promise.resolve(old.items);
    const query = this.serial
      .then(async () => {
        if (this.disposed) return [];
        const items = await this.read(kind);
        if (this.disposed) return [];
        this.values.set(kind, { at: this.now(), items });
        return items;
      })
      .finally(() => this.pending.delete(kind));
    this.pending.set(kind, query);
    this.serial = query.then(
      () => {},
      () => {},
    );
    return query;
  }
  dispose() {
    this.disposed = true;
    this.values.clear();
  }
}

export interface Owner {
  window: string;
  account: string;
  room: string;
  meeting?: string;
}
type RequestItem = {
  owner: Owner;
  run: (signal: AbortSignal) => Promise<string>;
  valid: () => boolean;
  finish: (value: string | null) => void;
  controller: AbortController;
  timer?: number;
};
export class ScreenQueue {
  private entries: RequestItem[] = [];
  constructor(private readonly timeout = 60000) {}
  request(owner: Owner, valid: () => boolean, run: RequestItem["run"]) {
    return new Promise<string | null>((finish) => {
      const item = { owner, valid, run, finish, controller: new AbortController() };
      this.entries.push(item);
      if (this.entries.length === 1) this.start(item);
    });
  }
  cancel(owner?: Owner) {
    const matches = this.entries.filter((item) => !owner || item.owner === owner);
    for (const item of matches) this.settle(item, null);
  }
  private settle(item: RequestItem, value: string | null) {
    const i = this.entries.indexOf(item);
    if (i < 0) return;
    this.entries.splice(i, 1);
    clearTimeout(item.timer);
    item.controller.abort();
    item.finish(value);
    if (!i)
      queueMicrotask(() => {
        const first = this.entries[0];
        if (first && !first.timer) this.start(first);
      });
  }
  private start(item: RequestItem) {
    if (!item.valid()) {
      this.settle(item, null);
      return;
    }
    item.timer = setTimeout(() => this.settle(item, null), this.timeout);
    void Promise.resolve()
      .then(() => item.controller.signal.throwIfAborted())
      .then(() => item.run(item.controller.signal))
      .then(
        (data) => {
          if (!item.controller.signal.aborted) this.settle(item, item.valid() ? data : null);
        },
        () => this.settle(item, null),
      );
  }
}
export const screenQueue = new ScreenQueue();

// The portal session and PipeWire FD must stay on the same D-Bus connection.
// A local check reads exactly one frame, then releases the stream and session.
export const screenBridge = String.raw`
imports.gi.versions.Gst="1.0";
const {Gio,GLib,Gst,GstApp}=imports.gi;
Gst.init(null);
function preview(source){
 const graph=Gst.parse_launch(source+" num-buffers=1 ! videoconvert ! videoscale ! video/x-raw,width=480,pixel-aspect-ratio=1/1 ! jpegenc quality=78 ! appsink name=output sync=false");
 try{
 const sink=graph.get_by_name("output");
 graph.set_state(Gst.State.PLAYING);
 const sample=sink.try_pull_sample(5000000000);
 if(!sample)throw Error("empty");
 const buffer=sample.get_buffer();
 if(buffer.get_size()>524288)throw Error("image too large");
 print(GLib.base64_encode(buffer.extract_dup(0,buffer.get_size())));
 }finally{graph.set_state(Gst.State.NULL)}
}
function portal(){
 const bus=Gio.DBus.session, name="org.freedesktop.portal.Desktop",path="/org/freedesktop/portal/desktop",iface="org.freedesktop.portal.ScreenCast";
 const loop=new GLib.MainLoop(null,false);
 function ask(method,signature,params,options){
  const handle="nsh"+GLib.uuid_string_random().replace(/-/g,"");
  const token=new GLib.Variant("s",handle);
  const obj=path+"/request/"+bus.get_unique_name().slice(1).replace(/\./g,"_")+"/"+handle;
  let answer;
  const watch=bus.signal_subscribe(name,"org.freedesktop.portal.Request","Response",obj,null,0,(_,a,b,c,d,v)=>{answer=v.recursiveUnpack();loop.quit()});
  try{
   bus.call_sync(name,path,iface,method,new GLib.Variant(signature,[...params,{...options,handle_token:token}]),null,0,8000,null);
   loop.run();
   if(!answer||answer[0]!==0)throw Error("cancelled");
   return answer[1]
  }finally{bus.signal_unsubscribe(watch)}
 }
 const session=ask("CreateSession","(a{sv})",[],{session_handle_token:new GLib.Variant("s","s"+GLib.uuid_string_random().replace(/-/g,""))}).session_handle;
 try{
  ask("SelectSources","(oa{sv})",[session],{types:new GLib.Variant("u",3),multiple:new GLib.Variant("b",false)});
  const streams=ask("Start","(osa{sv})",[session,""],{}).streams;
  if(!streams||!streams.length||!Number.isInteger(streams[0][0]))throw Error("empty");
  const [reply,fds]=bus.call_with_unix_fd_list_sync(name,path,iface,"OpenPipeWireRemote",new GLib.Variant("(oa{sv})",[session,{}]),null,0,6000,null,null);
  const fd=fds.get(reply.deepUnpack()[0]);
  preview("pipewiresrc fd="+fd+" path="+streams[0][0]);
 }finally{try{bus.call_sync(name,session,"org.freedesktop.portal.Session","Close",null,null,0,1500,null)}catch(e){}}
}
if(!ARGV.length){try{portal()}catch(e){if(e.message!=="cancelled")throw e;print("cancelled")}}
else if(ARGV.length===1&&/^[1-9][0-9]*$/.test(ARGV[0]))preview("ximagesrc use-damage=false show-pointer=false xid="+ARGV[0]);
else if(ARGV.length===4&&ARGV.every(v=>/^[0-9]{1,5}$/.test(v)))preview("ximagesrc use-damage=false show-pointer=false startx="+ARGV[0]+" starty="+ARGV[1]+" endx="+ARGV[2]+" endy="+ARGV[3]);
`;

export async function capturePreview(source: DisplaySource | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  const args =
    source?.kind === "screen" ? source.bounds?.map(String) : source ? [String(Number(source.id))] : [];
  if (!args || (source && (!args.length || args.some((v) => !/^\d+$/.test(v)))))
    throw Error("Invalid source");
  const child = process.spawn("/usr/bin/gjs", ["-c", screenBridge, ...args], {
    timeoutMs: 60000,
    lines: false,
  });
  const cancel = () => child.kill();
  signal.addEventListener("abort", cancel);
  let output = "";
  try {
    const status = await new Promise<boolean>((resolve) => {
      child.on("stdout", (s) => {
        if (output.length > 750000) cancel();
        else output += s;
      });
      child.on("exit", (e) => resolve(e.code === 0));
    });
    output = output.trim();
    signal.throwIfAborted();
    if (status && output === "cancelled") return "cancelled";
    if (!status || !/^\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(output) || output.length > 750000)
      throw Error("No preview");
    return "data:image/jpeg;base64," + output;
  } finally {
    signal.removeEventListener("abort", cancel);
    child.dispose();
  }
}
