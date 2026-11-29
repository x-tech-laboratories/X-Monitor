// X-Monitor's routes beside the base app's: the starting page while the engine loads its saved state, the REST routes
// scripts have always used, the push routes with their own tokens, Prometheus' /metrics, the socket agents dial into,
// and the Python dashboard's addresses leading to the same pages.

// ── Imports ──────────────────────────────────────────────────────────────────

import { timingSafeEqual } from "node:crypto";

import type { AppRoutes, HostServices } from "@x-tech-laboratories/x-app/app/services";
import type { Need } from "@x-tech-laboratories/x-app/server/account_sign_in";
import { bearer_of, match_declared_token } from "@x-tech-laboratories/x-app/server/declared_tokens";
import { metrics_content_type } from "@x-tech-laboratories/x-app/server/prometheus";
import { BAD_JSON } from "@x-tech-laboratories/x-app/server/replies";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import { is_pushable, type PushablePlugin } from "../core/contracts.ts";
import { find_monitor } from "../core/coordination/monitor_graph.ts";
import { create_logger_for } from "../core/logging.ts";
import { AGENT_PATH, register_agent_endpoint } from "./agent_endpoint.ts";
import type { ServerEngine } from "./engine_api.ts";
import { render } from "./exporters/prometheus.ts";
import { ApiError } from "./methods.ts";
import { acting_client, caller_now, type MonitorOwn } from "./services.ts";
import { register_starting_page } from "./startup.ts";
import { covers_monitor } from "./tokens.ts";

const log = create_logger_for("x_monitor.core.ui.api");

// ── Needs ────────────────────────────────────────────────────────────────────

// The REST routes that act on a monitor or the server need an operator; reading needs only signing in.
export function rest_needed(method: string, path: string): Need | null {
  if (method === "GET" || method === "HEAD") return null;
  if (/^\/api\/(monitors\/|notifications\/|log-levels$|config\/reload$)/.test(path)) return { role: "operator" };
  return null;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function own_of(services: () => HostServices): MonitorOwn | null {
  return (services().own as MonitorOwn | undefined) ?? null;
}

// Runs a call and answers with its result, or with its refusal's status and body.
async function answer(reply: FastifyReply, run: () => unknown): Promise<unknown> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ApiError) return reply.code(error.status).send(error.body);
    throw error;
  }
}

function query_number(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : Number.NaN;
}

function find_pushable(engine: ServerEngine, monitor_id: string): PushablePlugin | null {
  const plugin = find_monitor(engine, monitor_id);
  return plugin !== null && is_pushable(plugin) ? plugin : null;
}

function same_token(given: string, expected: string): boolean {
  const first = Buffer.from(given);
  const second = Buffer.from(expected);
  return first.length === second.length && timingSafeEqual(first, second);
}

// ── Routes ───────────────────────────────────────────────────────────────────

function register_rest(server: FastifyInstance, services: () => HostServices): void {
  // Before the services start there is nothing to answer with, which the starting page covers.
  const own = (): MonitorOwn => own_of(services)!;
  const methods = () => own().methods();
  const engine = () => own().engine() as unknown as ServerEngine;

  server.get("/api/health", async () => methods().get_health());
  server.get("/api/summary", async () => methods().get_summary());
  server.get("/api/monitors", async () => methods().list_monitors());
  server.get<{ Params: { monitor_id: string } }>("/api/monitors/:monitor_id", async (request, reply) => answer(reply, () => methods().get_monitor(request.params.monitor_id)));
  server.get("/api/metrics", async () => methods().list_metrics());

  server.post<{ Params: { monitor_id: string } }>("/api/monitors/:monitor_id/poll", async (request, reply) => answer(reply, () => methods().poll_monitor(request.params.monitor_id, caller_now(request.viewer ?? null))));
  server.post<{ Params: { monitor_id: string; action_id: string } }>("/api/monitors/:monitor_id/actions/:action_id", async (request, reply) =>
    answer(reply, () => methods().run_header_action(request.params.monitor_id, request.params.action_id, caller_now(request.viewer ?? null))));
  server.post<{ Params: { channel_id: string } }>("/api/notifications/:channel_id/test", async (request, reply) =>
    answer(reply, () => methods().send_test_notification(request.params.channel_id, caller_now(request.viewer ?? null))));

  server.get("/api/log-levels", async () => methods().list_log_levels());
  server.post("/api/log-levels", async (request, reply) => {
    const body = request.body as unknown;
    // A body that is not a JSON object is the caller's mistake, answered like any other bad value.
    if (body === BAD_JSON || typeof body !== "object" || body === null || Array.isArray(body)) return reply.code(400).send({ error: "expected a JSON object with logger and level" });
    const fields = body as { logger?: string | null; level?: string | null };
    return answer(reply, () => methods().set_log_level(fields.logger ?? null, fields.level ?? null, "REST API"));
  });
  server.post("/api/config/reload", async (_request, reply) => answer(reply, () => methods().reload_config("REST API")));

  // ── Push ───────────────────────────────────────────────────────────────

  type PushQuery = { status?: string; msg?: string; value?: string };
  const push = (request: FastifyRequest<{ Querystring: PushQuery }>, reply: FastifyReply, monitor_id: string, source: string | null) => {
    const value = query_number(request.query.value);
    if (Number.isNaN(value)) return reply.code(422).send({ error: "value must be a number" });
    return answer(reply, () => methods().push(monitor_id, request.query.status ?? "up", request.query.msg ?? null, value, source));
  };
  const with_monitor_token = async (request: FastifyRequest<{ Params: { monitor_id: string; token: string }; Querystring: PushQuery }>, reply: FastifyReply) => {
    const plugin = find_pushable(engine(), request.params.monitor_id);
    if (plugin === null) return reply.code(404).send({ error: "not found" });
    if (!plugin.token || !same_token(request.params.token, plugin.token)) return reply.code(401).send({ error: "invalid token" });
    return push(request, reply, request.params.monitor_id, null);
  };
  // A named token travels only in the header, so it never lands in a proxy's access log.
  const with_bearer = async (request: FastifyRequest<{ Params: { monitor_id: string }; Querystring: PushQuery }>, reply: FastifyReply) => {
    if (find_pushable(engine(), request.params.monitor_id) === null) return reply.code(404).send({ error: "not found" });
    const token = match_declared_token(own().context.declared_tokens(), bearer_of(request.headers.authorization));
    if (token === null) return reply.code(401).send({ error: "invalid token" });
    if (!covers_monitor(token, request.params.monitor_id)) {
      log.warn(`api: token ${JSON.stringify(token.name)} (${token.scope}) refused a push to ${JSON.stringify(request.params.monitor_id)}`);
      return reply.code(403).send({ error: `token '${token.name}' may not push to ${request.params.monitor_id}` });
    }
    return push(request, reply, request.params.monitor_id, `token '${token.name}'`);
  };
  server.get("/api/push/:monitor_id/:token", with_monitor_token);
  server.post("/api/push/:monitor_id/:token", with_monitor_token);
  server.get("/api/push/:monitor_id", with_bearer);
  server.post("/api/push/:monitor_id", with_bearer);

  server.get("/metrics", async (_request, reply) => reply.type(metrics_content_type).send(render(engine().db)));
}

// The agents' socket answers through the engine's hub, which exists once the services have started; the starting page
// turns agents away until then, and they dial again.
function register_agents(server: FastifyInstance, services: () => HostServices): Promise<void> {
  const hub = new Proxy({}, {
    get: (_target, key) => {
      const live = own_of(services)?.engine().connectors?.agents.hub as unknown as Record<PropertyKey, unknown> | undefined;
      // Closing before the engine started has nothing to close; the engine's shutdown closes its own hub too.
      if (live === undefined) return key === "close" ? () => undefined : undefined;
      const value = live[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(live) : value;
    },
  });
  return register_agent_endpoint(server, { hub } as unknown as Parameters<typeof register_agent_endpoint>[1]);
}

export function monitor_routes(): AppRoutes {
  return {
    open_paths: [AGENT_PATH, "/icon.svg", "/favicon.ico"],
    open_prefixes: ["/api/push/"],
    guarded_paths: ["/metrics"],
    needed: rest_needed,
    register: async (server, services) => {
      register_starting_page(server, () => own_of(services)?.engine().ready ?? false);
      // A token's requests are logged with its name, reads quietly, since a scraper makes one every few seconds.
      server.addHook("preHandler", async (request) => {
        const viewer = request.viewer;
        if (viewer?.via !== "token") return;
        const line = `auth: ${acting_client(viewer)} ${request.method} ${request.url.split("?")[0]}`;
        if (request.method === "GET" || request.method === "HEAD") log.debug(line);
        else log.info(line);
      });
      register_rest(server, services);
      await register_agents(server, services);
      // The page routes by its hash, so the Python dashboard's addresses, as in older notifications and bookmarks, lead to the same pages.
      server.get<{ Params: { id: string } }>("/monitor/:id", async (request, reply) => reply.redirect(`/#/monitor/${encodeURIComponent(request.params.id)}`));
      for (const section of ["events", "schedules", "logs"]) server.get(`/${section}`, async (_request, reply) => reply.redirect(`/#/${section}`));
    },
  };
}
