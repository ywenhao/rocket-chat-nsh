import { RequestError } from "./protocol";
import type { Request } from "./management";

export const supportGrants = {
  tags: "manage-livechat-tags",
  monitors: "manage-livechat-monitors",
  units: "manage-livechat-units",
  sla: "manage-livechat-sla",
  priorities: "manage-livechat-priorities",
} as const;

export type Catalog = keyof typeof supportGrants;

export interface Entry {
  _id: string;
  name?: string;
  username?: string;
  description?: string;
  departments?: string[];
  dueTimeInMinutes?: number;
  i18n?: string;
  sortItem?: number;
  visibility?: "public" | "private";
  numMonitors?: number;
  numDepartments?: number;
}

export type UnitMonitor = { monitorId: string; username: string };

export interface UnitScope {
  monitors: UnitMonitor[];
  departments: string[];
}

export interface RecordChange {
  id?: string;
  name: string;
  description: string;
  departments: string[];
  monitors: UnitMonitor[];
  visibility: "public" | "private";
  minutes: number;
}

function segment(value: string) {
  if (!value || value === "." || value === "..") {
    throw new RequestError(400, "error.invalidResponse");
  }

  return encodeURIComponent(value);
}

export class SupportApi {
  constructor(private readonly request: Request) {}

  async list(
    kind: Catalog,
    offset: number,
    cancel: AbortSignal,
    agent?: { department?: string },
  ) {
    const params = new URLSearchParams({ count: "50", offset: String(offset) });

    if (kind === "tags") {
      if (!agent) {
        params.set("viewAll", "true");
      } else if (agent.department) {
        params.set("department", agent.department);
      }
    }

    const result = await this.request<Partial<Record<Catalog, Entry[]>> & { total: number }>(
      "livechat/" + kind + "?" + params.toString(),
      undefined,
      cancel,
    );

    const items = result[kind];

    if (
      !Array.isArray(items) ||
      !Number.isSafeInteger(result.total) ||
      items.some((entry) => !entry._id)
    ) {
      throw new RequestError(0, "error.invalidResponse");
    }

    return {
      items:
        kind === "priorities"
          ? items.slice().sort((a, b) => (a.sortItem ?? 99) - (b.sortItem ?? 99))
          : items,
      total: result.total,
    };
  }

  async unitScope(unit: Entry, cancel: AbortSignal): Promise<UnitScope> {
    const base = "livechat/units/" + segment(unit._id);
    const { monitors } = await this.request<{ monitors: UnitMonitor[] }>(
      base + "/monitors",
      undefined,
      cancel,
    );

    const departments: string[] = [];
    let total = 0;
    do {
      const page = await this.request<{ departments: { _id: string }[]; total: number }>(
        base + "/departments?count=50&offset=" + departments.length,
        undefined,
        cancel,
      );

      total = page.total;

      if (
        !Number.isSafeInteger(total) ||
        total > 5000 ||
        (!page.departments.length && total > departments.length)
      ) {
        throw new RequestError(400, "error.invalidResponse");
      }

      departments.push(...page.departments.map((d) => d._id));
    } while (departments.length < total);
    const ids = new Set(departments);

    if (
      !Array.isArray(monitors) ||
      monitors.some((m) => !m.monitorId || !m.username) ||
      ids.size !== total ||
      ids.has("") ||
      (unit.numDepartments !== undefined && unit.numDepartments !== total) ||
      (unit.numMonitors !== undefined && unit.numMonitors !== monitors.length)
    ) {
      throw new RequestError(400, "error.invalidResponse");
    }

    return {
      monitors: monitors.map(({ monitorId, username }) => ({ monitorId, username })),
      departments,
    };
  }

  async save(kind: Catalog, input: RecordChange, cancel: AbortSignal) {
    const { id, name, description, minutes, departments, monitors, visibility } = input;
    const path = "livechat/" + kind + (id ? "/" + segment(id) : "");
    if (!name.trim()) {
      throw new RequestError(400, "error.invalidResponse");
    }

    switch (kind) {
      case "monitors":
        return this.request("livechat/monitors.create", { username: name }, cancel);
      case "tags":
        return this.request(
          "livechat/tags.save",
          {
            ...(id ? { _id: id } : {}),
            tagData: { name, description },
            ...(id || departments.length ? { tagDepartments: departments } : {}),
          },

          cancel,
        );
      case "sla":
        if (!Number.isSafeInteger(minutes) || minutes < 1) {
          throw new RequestError(400, "error.invalidResponse");
        }

        return this.request(
          path,
          { name, description, dueTimeInMinutes: minutes },
          cancel,
          id ? "PUT" : undefined,
        );
      case "priorities":
        if (!id) {
          throw new RequestError(400, "error.invalidResponse");
        }

        return this.request(path, { name }, cancel, "PUT");
      case "units":
        if (!departments.length || !monitors.length) {
          throw new RequestError(400, "error.invalidResponse");
        }

        return this.request(
          path,
          {
            unitData: { name, visibility },
            unitDepartments: departments.map((departmentId) => ({ departmentId })),
            unitMonitors: monitors,
          },

          cancel,
        );
    }
  }

  remove(kind: Catalog, item: Entry, cancel: AbortSignal) {
    const path = "livechat/" + kind + "/" + segment(item._id);
    if (kind === "tags") {
      return this.request("livechat/tags.delete", { id: item._id }, cancel);
    }

    if (kind === "monitors") {
      return this.request("livechat/monitors.delete", { username: item.username }, cancel);
    }

    if (kind === "priorities") {
      return this.request(path, { reset: true }, cancel, "PUT");
    }

    return this.request(path, undefined, cancel, "DELETE");
  }

  setQueue(rid: string, kind: "sla" | "priorities", id: string, cancel: AbortSignal) {
    const room = segment(rid);

    if (kind === "sla") {
      if (!id) {
        throw new RequestError(400, "error.invalidResponse");
      }

      return this.request("livechat/inquiry.setSLA", { roomId: rid, sla: id }, cancel, "PUT");
    }

    return this.request(
      "livechat/room/" + room + "/priority",
      id ? { priorityId: id } : undefined,
      cancel,
      id ? undefined : "DELETE",
    );
  }
}
