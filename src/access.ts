import { RequestError } from "./protocol";
import type { Request } from "./management";

export type Attribute = { key: string; values: string[] };

export type Definition = Attribute & { _id: string };

export type ControlledRoom = {
  _id: string;
  name?: string;
  fname?: string;
  abacAttributes?: Attribute[];
  abacAttributesRedacted?: boolean;
};

type Verdict = "compliant" | "nonCompliant" | "inconclusive";

export interface MemberPreview {
  members: { _id: string; name?: string; username?: string; verdict: Verdict }[];
  editor?: Verdict;
  checked: number;
  count: number;
  total?: number;
  next?: { _id: string; username: string };
}

function invalid(): never {
  throw new RequestError(400, "error.invalidResponse");
}

const tag = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[a-zA-Z0-9_-]+$/.test(s) &&
  !["__proto__", "constructor", "prototype"].includes(s);

export function validAttribute(a: Attribute) {
  return (
    !!a &&
    tag(a.key) &&
    Array.isArray(a.values) &&
    !!a.values.length &&
    a.values.every(tag) &&
    new Set(a.values).size === a.values.length
  );
}

export function assignment(fields: Attribute[]) {
  if (
    !Array.isArray(fields) ||
    fields.length > 10 ||
    fields.some((a) => !validAttribute(a) || a.values.length > 10) ||
    new Set(fields.map((a) => a.key)).size !== fields.length
  ) {
    return;
  }

  return Object.fromEntries(
    fields
      .map((a) => [a.key, [...a.values].sort()])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  ) as Record<string, string[]>;
}

export function permitted(attrs: Attribute[], options: Attribute[], required: string[]) {
  return (
    !!attrs.length &&
    !!assignment(attrs) &&
    required.every((key) => attrs.some((a) => a.key === key)) &&
    attrs.every((a) => {
      const spec = options.find((s) => s.key === a.key);
      return spec && a.values.every((value) => spec.values.includes(value));
    })
  );
}

export class AccessApi {
  constructor(private readonly request: Request) {}

  async definitions(offset: number, signal: AbortSignal) {
    const response = await this.request<{ attributes: Definition[]; total: number }>(
      "abac/attributes?count=30&offset=" + offset,
      undefined,
      signal,
    );

    if (
      !Array.isArray(response.attributes) ||
      response.attributes.some((a) => !validAttribute(a) || !a._id)
    ) {
      invalid();
    }

    return response;
  }

  async save(
    a: Attribute,
    initial: Definition | undefined,
    remove: boolean,
    signal: AbortSignal,
  ) {
    if (!validAttribute(a)) {
      invalid();
    }

    if (!initial) {
      if (remove) {
        invalid();
      }

      return this.request("abac/attributes", { key: a.key, values: a.values }, signal);
    }

    const path = "abac/attributes/" + encodeURIComponent(initial._id);
    const current = await this.request<Definition>(path, undefined, signal);

    if (
      current.key !== initial.key ||
      JSON.stringify(current.values) !== JSON.stringify(initial.values)
    ) {
      throw new RequestError(409, "error.staleSetup");
    }

    const { inUse } = await this.request<{ inUse: boolean }>(
      "abac/attributes/" + encodeURIComponent(initial.key) + "/is-in-use",
      undefined,
      signal,
    );

    if (
      inUse !== false &&
      (remove || a.key !== initial.key || initial.values.some((v) => !a.values.includes(v)))
    ) {
      throw new RequestError(409, "error.attributeUsed");
    }

    signal.throwIfAborted();
    return remove
      ? this.request(path, undefined, signal, "DELETE")
      : this.request(path, { key: a.key, values: a.values }, signal, "PUT");
  }

  async rooms(key: string, offset: number, signal: AbortSignal) {
    const q = new URLSearchParams({ count: "30", offset: String(offset) });

    if (key) {
      q.set("filter", key);
      q.set("filterType", "attribute");
    }

    const r = await this.request<{ rooms: ControlledRoom[]; total: number }>(
      "abac/rooms?" + q,
      undefined,
      signal,
    );

    if (!Array.isArray(r.rooms) || r.rooms.some((room) => !room?._id)) {
      invalid();
    }

    return r;
  }

  async choices(rid: string, signal: AbortSignal) {
    const r = await this.request<{ attributes: Attribute[]; requiredKeys: string[] }>(
      "abac/attributes.listAssignable?rid=" + encodeURIComponent(rid),
      undefined,
      signal,
    );

    if (
      !Array.isArray(r.attributes) ||
      r.attributes.some((a) => !validAttribute(a)) ||
      !Array.isArray(r.requiredKeys) ||
      !r.requiredKeys.every(tag)
    ) {
      invalid();
    }

    return r;
  }

  async preview(
    rid: string,
    draft: Attribute[],
    signal: AbortSignal,
    after?: MemberPreview["next"],
  ) {
    const attributes = assignment(draft);
    if (!rid || !attributes || !draft.length) {
      invalid();
    }

    const r = await this.request<MemberPreview>(
      "abac/rooms.evaluateMembership",
      { rid, attributes, ...(after ? { after } : {}) },
      signal,
    );

    if (
      !Array.isArray(r.members) ||
      r.members.length !== r.count ||
      !Number.isSafeInteger(r.checked) ||
      r.members.some(
        (m) => !m?._id || !["compliant", "nonCompliant", "inconclusive"].includes(m.verdict),
      ) ||
      (r.next && (!r.next._id || !r.next.username || r.next._id === after?._id))
    ) {
      invalid();
    }

    return r;
  }

  async assign(rid: string, draft: Attribute[], signal: AbortSignal) {
    const { attributes: options, requiredKeys } = await this.choices(rid, signal);
    if (!rid || !permitted(draft, options, requiredKeys)) {
      invalid();
    }

    signal.throwIfAborted();
    await this.request(
      "abac/rooms/" + encodeURIComponent(rid) + "/attributes",
      { attributes: assignment(draft) },
      signal,
    );
  }
}
