import { signal, Storage } from "nsh";
import { compareSemver, parseSemver } from "./updater";

// Rocket.Chat Desktop 4.20.0 supported-versions public key (SPKI).
const signingKey =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAvZ/T/RHOr6+yo/iMLUlfagMiMLFxQR/5Qtc85ykMBvKZqbBGb9zU68VB9n54alrbZG5FdcHkSJXgJIBXF2bkTGTfBi58JmltZirSWzvXoXnT4ieGNZv+BqnP9zzj9HXOVhVncbRmJPEIJOZfL9AQbeix3rPgZx3ZepAaoMQnz11dZKDGzkMN75WkTdf324X3DeFgLVmjsYuAcLl/AJMAuPKSSt0XOQUsfrT7rEqXIrj8rIJcWxIHICMRrwfjw2Qh+3pfIrh7XSzxlW4zCKBNRpavrrCnpOFRfkC5T9eMKLgyapjufOtbjuzu25N3urBsg6oRFNzsGXWp1C7DwUO2kwIDAQAB";
type Warning = {
  remainingDays: number;
  roles?: string[];
  title?: string;
  subtitle?: string;
  description?: string;
  params?: Record<string, string>;
  link?: string;
};

type Entry = { version: string; expiration: string; messages?: Warning[] };

export type SupportList = {
  timestamp?: string;
  enforcementStartDate?: string;
  versions: Entry[];
  messages?: Warning[];
  exceptions?: { domain?: string; uniqueId?: string; versions: Entry[]; messages?: Warning[] };
  i18n?: Record<string, Record<string, string>>;
};

export type SiteVersion = {
  version: string;
  minimumDesktop?: string;
  hash?: string;
  signed?: string;
  uniqueId?: string;
};

const decode = (value: string) =>
  Buffer.from(value.replaceAll("-", "+").replaceAll("_", "/"), "base64");

function validEntry(e: Entry) {
  return (
    !!e &&
    typeof e.version === "string" &&
    typeof e.expiration === "string" &&
    Number.isFinite(Date.parse(e.expiration))
  );
}

export async function verifiedList(
  token: unknown,
  key = signingKey,
): Promise<SupportList | undefined> {
  if (
    typeof token !== "string" ||
    token.length > 180000 ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
  ) {
    return;
  }

  try {
    const [header, payload, signature] = token.split(".");
    const fields = JSON.parse(decode(header).toString("utf8"));
    if (fields?.alg !== "RS256" || fields.crit || fields.b64 === false) {
      return;
    }

    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const publicKey = await crypto.subtle.importKey(
      "spki",
      new Uint8Array(decode(key)),
      algorithm,
      false,
      ["verify"],
    );

    if (
      !(await crypto.subtle.verify(
        algorithm.name,
        publicKey,
        new Uint8Array(decode(signature)),
        new TextEncoder().encode(header + "." + payload),
      ))
    ) {
      return;
    }

    const data = JSON.parse(decode(payload).toString("utf8"));

    if (
      !Array.isArray(data.versions) ||
      !data.versions.length ||
      !data.versions.every(validEntry)
    ) {
      return;
    }

    // The official signed feed uses {} for a workspace without exceptions.
    const exceptions = data.exceptions;

    if (exceptions != null) {
      if (typeof exceptions !== "object" || Array.isArray(exceptions)) {
        return;
      }

      if (!Object.keys(exceptions).length) {
        delete data.exceptions;
      } else if (
        !Array.isArray(exceptions.versions) ||
        !exceptions.versions.every(validEntry)
      ) {
        return;
      }
    }

    const now = Date.now() / 1000;

    if (
      (data.exp !== undefined && (!Number.isFinite(data.exp) || data.exp <= now)) ||
      (data.nbf !== undefined && (!Number.isFinite(data.nbf) || data.nbf > now))
    ) {
      return;
    }

    return data as SupportList;
  } catch {
    return;
  }
}

function series(v: string) {
  const ver = parseSemver(v);
  return ver && [ver.major, ver.minor].join(".");
}

export function evaluateSupport(
  list: SupportList,
  site: SiteVersion,
  base: string,
  now: number,
  cached = false,
) {
  const current = parseSemver(site.version);

  if (!current) {
    return;
  }

  const exceptions = list.exceptions;
  const domain = new URL(base).hostname;
  const scoped =
    exceptions &&
    (!exceptions.domain || exceptions.domain === domain) &&
    (!exceptions.uniqueId || exceptions.uniqueId === site.uniqueId);
  const special = scoped
    ? exceptions.versions.filter((e) => {
        const prefix = /^sha-\s*([a-f\d]+)\s*$/i.exec(e.version)?.[1];

        return (
          e.version === site.version ||
          (!!site.hash && e.version === site.hash) ||
          (!!prefix && site.hash?.toLowerCase().startsWith(prefix.toLowerCase()))
        );
      })
    : [];
  const normal = list.versions.filter((e) => series(e.version) === series(site.version));
  const latest = (entries: Entry[]) =>
    entries.slice().sort((a, b) => Date.parse(b.expiration) - Date.parse(a.expiration))[0];
  const exception = latest(special.filter((e) => Date.parse(e.expiration) > now));
  const entry = exception ?? latest(normal) ?? latest(special);
  const enforcement = Date.parse(list.enforcementStartDate ?? "");
  let expires = entry ? Date.parse(entry.expiration) : enforcement;

  if (!entry && !current.pre.length) {
    const stable = list.versions
      .filter((e) => {
        const s = parseSemver(e.version);
        return !!s && !s.pre.length;
      })
      .sort((a, b) => compareSemver(b.version, a.version));
    const max = stable.length && parseSemver(stable[0].version);

    if (
      max &&
      ((current.major === max.major &&
        current.minor > max.minor &&
        (cached || current.minor === max.minor + 1)) ||
        (current.major === max.major + 1 && (cached || current.minor === 0)))
    ) {
      return { expired: false, expires: undefined, days: undefined, messages: [] };
    }
  }

  if (expires <= now && enforcement > now) {
    expires = enforcement;
  }

  if (!Number.isFinite(expires)) {
    return;
  }

  const fromSpecial = !!entry && special.includes(entry);
  const messages = fromSpecial
    ? (entry.messages ?? exceptions?.messages ?? list.messages)
    : (entry?.messages ?? list.messages);
  return {
    expired: expires <= now && Number.isFinite(enforcement) && enforcement <= now,
    expires,
    days: Math.max(0, Math.ceil((expires - now) / 86400000)),
    messages: Array.isArray(messages) ? messages : [],
  };
}

export function warningText(
  list: SupportList,
  check: NonNullable<ReturnType<typeof evaluateSupport>>,
  site: SiteVersion,
  base: string,
  name: string,
  roles: string[],
  lang: string,
  now: number,
) {
  if (check.expires === undefined) {
    return;
  }

  const hours = Math.floor((check.expires - now) / 3600000);
  const msg = check.messages
    .filter(
      (m) =>
        m &&
        Number.isFinite(m.remainingDays) &&
        m.remainingDays * 24 >= hours &&
        (!m.roles || (Array.isArray(m.roles) && m.roles.some((role) => roles.includes(role)))),
    )
    .sort((a, b) => a.remainingDays - b.remainingDays)[0];
  if (!msg) {
    return;
  }

  const params: Record<string, string> = {
    instance_version: site.version,
    instance_ws_name: name,
    instance_domain: new URL(base).hostname,
    remaining_days: String(check.days),
    ...msg.params,
  };

  const phrases = [msg.title, msg.subtitle, msg.description].flatMap((key) => {
    if (typeof key !== "string") {
      return [];
    }

    const text = list.i18n?.[lang]?.[key] ?? list.i18n?.en?.[key];
    if (typeof text !== "string") {
      return [];
    }

    return [
      text
        .replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, k) =>
          Object.hasOwn(params, k) ? String(params[k]) : "",
        )
        .slice(0, 640),
    ];
  });

  if (!phrases.length) {
    return;
  }

  return {
    text: phrases.join(" · "),
    link: typeof msg.link === "string" && msg.link.startsWith("https://") ? msg.link : "",
  };
}

const mute = signal<Record<string, number>>({});
const writes = new Map<string, Promise<void>>();

export class SupportPolicy {
  private seq = 0;
  private state = signal<{ list: SupportList; site: SiteVersion; cached: boolean } | null>(
    null,
  );

  readonly busy = signal(false);
  readonly cloudSite = signal<SiteVersion | null>(null);
  readonly cloudFailed = signal(false);
  private cloudRequest?: AbortController;
  private readonly key: string;

  constructor(private base: string) {
    this.key = "server-support:v1:" + base;
  }

  // Only a user-confirmed diagnostics action can disclose the hostname and
  // installation ID. Never reuse a workspace client or its authentication.
  async checkOfficial(site: SiteVersion) {
    if (this.busy() || this.cloudSite() !== site || !site.uniqueId) {
      return;
    }

    const controller = (this.cloudRequest = new AbortController());
    const params = new URLSearchParams({
      domain: new URL(this.base).hostname,
      uniqueId: site.uniqueId,
      source: "desktop",
    });

    const url = "https://releases.rocket.chat/v2/server/supportedVersions?" + params.toString();
    this.busy.set(true);
    this.cloudFailed.set(false);

    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) {
          await new Promise<void>((done) => setTimeout(done, 2000));
        }

        if (controller.signal.aborted) {
          return;
        }

        try {
          const response = await fetch(url, {
            redirect: "error",
            credentials: "omit",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
          });

          if (!response.ok) {
            if (response.status >= 500) {
              continue;
            }

            break;
          }

          const { signed } = (await response.json()) as { signed?: string };
          if (!(await verifiedList(signed))) {
            break;
          }

          if (!controller.signal.aborted) {
            await this.update({ ...site, signed });
          }

          return;
        } catch {
          if (controller.signal.aborted) {
            return;
          }
        }
      }

      if (!controller.signal.aborted) {
        this.cloudFailed.set(true);
      }
    } finally {
      if (this.cloudRequest === controller) {
        this.cloudRequest = undefined;
        this.busy.set(false);
      }
    }
  }

  async update(site?: SiteVersion) {
    this.cloudRequest?.abort();
    this.cloudRequest = undefined;
    this.cloudFailed.set(false);
    this.cloudSite.set(null);
    const seq = ++this.seq;
    this.busy.set(true);

    try {
      await writes.get(this.key);
      const raw = await Storage.getItem(this.key).catch(() => null);
      let saved: { signed?: string; site?: SiteVersion } = {};

      if (raw) {
        try {
          saved = JSON.parse(raw) ?? {};
        } catch {
          /* Unreadable cache is not evidence. */
        }
      }

      const [fresh, prior] = await Promise.all([
        verifiedList(site?.signed),
        verifiedList(saved.signed),
      ]);

      const muted = Number(await Storage.getItem(this.key + ":mute").catch(() => 0));
      if (seq !== this.seq) {
        return;
      }

      if (muted > Date.now() && muted <= Date.now() + 43200000) {
        mute.update((m) => ({ ...m, [this.base]: muted }));
      }

      const actual = site?.version ? site : saved.site;

      if (
        !fresh &&
        site?.version &&
        typeof site.uniqueId === "string" &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(site.uniqueId)
      ) {
        this.cloudSite.set({ version: site.version, hash: site.hash, uniqueId: site.uniqueId });
      }

      const list =
        prior &&
        (!fresh ||
          (Date.parse(prior.timestamp ?? "") || 0) > (Date.parse(fresh.timestamp ?? "") || 0))
          ? prior
          : fresh;
      if (!actual || typeof actual.version !== "string" || !list) {
        this.state.set(null);
        return;
      }

      const identity = {
        version: actual.version,
        hash: typeof actual.hash === "string" ? actual.hash : undefined,
        uniqueId: typeof actual.uniqueId === "string" ? actual.uniqueId : undefined,
      };

      this.state.set({ list, site: identity, cached: list !== fresh });

      if (site && fresh && list === fresh) {
        const write = Storage.setItem(
          this.key,
          JSON.stringify({ site: identity, signed: site.signed }),
        ).catch(() => {});
        writes.set(this.key, write);
        await write;
        if (writes.get(this.key) === write) {
          writes.delete(this.key);
        }
      }
    } finally {
      if (seq === this.seq) {
        this.busy.set(false);
      }
    }
  }

  result(now: number) {
    const s = this.state();
    if (!s) {
      return;
    }

    const check = evaluateSupport(s.list, s.site, this.base, now, s.cached);
    return check ? { ...check, ...s } : undefined;
  }

  warning(now: number, lang: string, name: string, roles: string[]) {
    const r = this.result(now);
    if (!r || this.busy() || mute()[this.base] > now || r.days === undefined) {
      return;
    }

    const warning = warningText(r.list, r, r.site, this.base, name, roles, lang, now);
    if (!warning && (r.messages.length || (!r.expired && r.days > 30))) {
      return;
    }

    return { days: r.days, expired: r.expired, ...warning };
  }

  dismiss() {
    const until = Date.now() + 43200000;
    mute.update((m) => ({ ...m, [this.base]: until }));
    void Storage.setItem(this.key + ":mute", String(until)).catch(() => {});
  }

  close() {
    ++this.seq;
    this.cloudRequest?.abort();
  }
}
