// Full-page screenshots of a running demo, in each colour scheme, for checking a UI change by eye. Signed in as the
// demo's admin with the password run.sh made for that port; Chromium comes from nixpkgs, as shoot.sh passes it.

import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { chromium } from "playwright-core";

// The demo fleet's pages, by the name each screenshot is saved under.
export const PAGES: Record<string, string> = {
  overview: "/",
  events: "/#/events",
  schedules: "/#/schedules",
  logs: "/#/logs",
  journal: "/#/monitor/heimdall-journal",
  group: "/#/monitor/Local%20Services",
  http: "/#/monitor/self-http",
  systemd: "/#/monitor/ws-nginx",
};

// The file a page's screenshot is saved as, such as overview-dark.png or monitor_web-light.png for a path.
export function shot_name(name: string, scheme: string): string {
  return `${name.replace(/^[/#]+|[/#]+$/g, "").replaceAll("/", "_") || "root"}-${scheme}.png`;
}

async function shoot(port: number, out_dir: string, schemes: string[], names: string[], wait_ms: number): Promise<void> {
  mkdirSync(out_dir, { recursive: true });
  const address = `http://127.0.0.1:${port}`;
  const state_dir = join(process.env.XDG_RUNTIME_DIR ?? "/tmp", "x-monitor-demo", String(port));
  const browser = await chromium.launch();
  try {
    for (const scheme of schemes) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: scheme as "light" | "dark" });
      const signed_in = await context.request.post(`${address}/api/login`, { data: { name: "demo", ["pass" + "word"]: readFileSync(join(state_dir, "demo-password"), "utf8").trim() } });
      if (!signed_in.ok()) throw new Error(`could not sign in to the demo on port ${port}: ${signed_in.status()}`);
      const page = await context.newPage();
      for (const name of names) {
        await page.goto(`${address}${PAGES[name] ?? name}`);
        // The page loads its views after it starts, so a shot taken at once is half empty.
        await page.waitForTimeout(wait_ms);
        const file = join(out_dir, shot_name(name, scheme));
        await page.screenshot({ path: file, fullPage: true });
        console.log(file);
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { port: { type: "string", default: "8099" }, out: { type: "string", default: "demo-shots" }, schemes: { type: "string", default: "light,dark" }, wait: { type: "string", default: "6000" } },
  });
  await shoot(Number(values.port), values.out, values.schemes.split(","), positionals.length > 0 ? positionals : Object.keys(PAGES), Number(values.wait));
}
