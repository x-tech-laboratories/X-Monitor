import { describe, expect, it } from "vitest";

import { entry_rows, grouped_rows, journal_monitors, logs_view, run_search, search_kwargs, search_logs, summary_text, type JournalLike } from "../../src/server/views/logs.ts";

// ── Logs ─────────────────────────────────────────────────────────────────────

function journal(id: string, host: string): JournalLike {
  return { id, name: id, target: host, config: { type: "journal" }, children: [], max_entries: 500 };
}

function entry(message: string, epoch: number, priority = 6, unit = "nginx.service", cursor: string | null = null): Record<string, unknown> {
  return { epoch, cursor: cursor ?? message, priority, unit, identifier: "", pid: "1", message };
}

const HEARTH = journal("hearth-journal", "hearth");
const RIDGE = journal("ridge-journal", "ridge");

// Answers each monitor's search with canned entries, or fails it.
function engine(answers: Record<string, Record<string, unknown>[] | string | Error>, plugins: JournalLike[] = []) {
  const calls: [string, string, Record<string, unknown>][] = [];
  return {
    plugins,
    calls,
    async dispatch_action(plugin: unknown, action_id: string, args: Record<string, unknown> = {}): Promise<[boolean, Record<string, string> | null]> {
      const monitor = plugin as JournalLike;
      calls.push([monitor.id, action_id, args]);
      const answer = answers[monitor.id];
      if (answer instanceof Error) throw answer;
      if (typeof answer === "string") return [false, { content: answer }];
      return [true, { entries: JSON.stringify(answer) }];
    },
  };
}

describe("the logs view", () => {
  it("merges rows from every host newest first", () => {
    const rows = entry_rows([[HEARTH, [entry("a", 10), entry("c", 30)]], [RIDGE, [entry("b", 20, 3)]]]);
    expect(rows.map((row) => [row.host, row.message])).toEqual([["hearth", "c"], ["ridge", "b"], ["hearth", "a"]]);
    expect(rows[1].priority_name).toBe("err");
    expect(rows[1].priority_badge).toBe("bad");
  });

  it("shows an entry's identifier when it has no unit", () => {
    expect(entry_rows([[HEARTH, [{ ...entry("a", 1, 6, ""), identifier: "kernel" }]]])[0].unit).toBe("kernel");
  });

  it("puts each entry under one row per grouped value", () => {
    const rows = entry_rows([[HEARTH, [entry("a", 30), entry("b", 20, 6, "sshd.service"), entry("c", 10)]]]);
    expect(grouped_rows(rows, "unit").map((row) => [row.group, row.parent])).toEqual([
      ["nginx.service (2)", null], ["", "group:nginx.service"], ["", "group:nginx.service"], ["sshd.service (1)", null], ["", "group:sshd.service"],
    ]);
  });

  it("runs priority groups from the most severe", () => {
    const rows = entry_rows([[HEARTH, [entry("a", 30, 6), entry("b", 20, 3)]]]);
    expect(grouped_rows(rows, "priority").filter((row) => row.parent === null).map((row) => row.group)).toEqual(["err (1)", "info (1)"]);
  });

  it("leaves the rows as they are with no grouping", () => {
    const rows = entry_rows([[HEARTH, [entry("a", 1)]]]);
    expect(grouped_rows(rows, "")).toBe(rows);
  });

  it("searches only journal monitors", () => {
    const group = { id: "host", name: "host", config: { type: "group" }, target: "", children: [HEARTH, { id: "cpu", name: "cpu", target: "", config: { type: "cpu" }, children: [] }] };
    expect(journal_monitors([group, RIDGE, HEARTH])).toEqual([HEARTH, RIDGE]);
  });

  it("names hosts that could not be searched", () => {
    expect(summary_text(1, 1, [])).toBe("1 entry from 1 host");
    expect(summary_text(5, 2, [["orbit", "timed out"]])).toBe("5 entries from 2 hosts. Not searched: orbit (timed out)");
  });

  it("defaults the search to every priority", () => {
    expect(search_kwargs("1h", null, " nginx ", "", "100")).toEqual({ since: "1h", priority: 7, unit: "nginx", text: "", limit: 100 });
  });

  it("searches every host and reports the ones that failed", async () => {
    const fake = engine({ [HEARTH.id]: [entry("a", 1)], [RIDGE.id]: "Permission denied" });
    const [found, failures] = await run_search(fake, [HEARTH, RIDGE], search_kwargs("1h", 6, "", "", 500));
    expect(found).toEqual([[HEARTH, [entry("a", 1)]]]);
    expect(failures).toEqual([["ridge", "Permission denied"]]);
    expect(fake.calls.map((call) => call[0])).toEqual([HEARTH.id, RIDGE.id]);
  });

  it("reports a host whose search throws rather than throwing", async () => {
    const [found, failures] = await run_search(engine({ [HEARTH.id]: new Error("refused") }), [HEARTH], search_kwargs("1h", 6, "", "", 500));
    expect(found).toEqual([]);
    expect(failures).toEqual([["hearth", "refused"]]);
  });

  it("searches every host from the page and lists the entries", async () => {
    const fake = engine({ [HEARTH.id]: [entry("disk full", 20, 3)], [RIDGE.id]: [entry("started", 10)] }, [HEARTH, RIDGE]);
    const result = await search_logs(fake, null, search_kwargs("1h", 6, "", "", 500));
    expect(result.summary).toBe("2 entries from 2 hosts");
    expect(result.rows.map((row) => row.message)).toEqual(["disk full", "started"]);
    expect(new Set(fake.calls.map((call) => call[0]))).toEqual(new Set([HEARTH.id, RIDGE.id]));
  });

  it("asks for a host when none is chosen", async () => {
    expect((await search_logs(engine({}, [HEARTH]), [], search_kwargs("1h", 6, "", "", 500))).summary).toBe("Pick at least one host");
  });

  it("knows when there is nothing to search", () => {
    expect(logs_view({ plugins: [] }).monitors).toEqual([]);
    expect(logs_view({ plugins: [{ ...HEARTH, max_entries: 200 }] }).default_limit).toBe(200);
  });
});
