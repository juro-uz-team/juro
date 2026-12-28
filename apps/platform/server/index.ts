import "../lib/runtime/node-globals";
import {initializeControlCenterEnvironment} from "../../../scripts/control-center-runtime.mjs";
import { controlFeatureUnavailable } from "../lib/control-center/features";
import { publicApiRequestBodyLimit } from "../lib/request-body";
import { STATUS_ORIGIN_HEADER } from "../lib/operations/status-metadata";
import { LAWYER_HOST_REQUEST_HEADER } from "../lib/platform/lawyer-entry-routing";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import next from "next";
import { getSelfHostedRuntime } from "../lib/runtime/self-hosted";
import { handleInternalAdminRequest } from "../lib/auth/admin-internal-api";
import { INTERNAL_REQUEST_PATH_HEADER, isAuthenticatedPlatformPathReady, isPaymentPage } from "../lib/platform/routing";
import { nativeHttpConfiguration, normalizeNativeRequest } from "../../../scripts/native-http.mjs";
import { googleTagCsp } from "../../../scripts/google-tag.mjs";
import { routeNativeDomain } from "../lib/runtime/domain-routing";
import { getSessionUser } from "../lib/auth/session";
import { legacyPracticeAccessDenied, legacyPracticeSensitivePath } from "../lib/practice/access";

initializeControlCenterEnvironment(process.env);
const config = nativeHttpConfiguration(process.env, "platform");
const { port } = config;
const internalConfig = nativeHttpConfiguration({ ...process.env, PRIVATE_DEVELOPMENT: "true", PLATFORM_HOST_ROLE: "app", PORT: String(port) }, "platform");
// Each domain has its own loopback listener so Next constructs the correct
// origin for CSRF checks, authentication and server-rendered request URLs.
const app = next({ dev: process.env.NODE_ENV !== "production", hostname: new URL(config.origin).hostname, port: config.privateMode ? port : 443 });
await app.prepare();
const handle = app.getRequestHandler();

function secureResponse(response: ServerResponse, payment: boolean) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=(), usb=(), microphone=(self)");
  response.setHeader("X-Frame-Options", "DENY");
  response.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  const tags = payment ? null : googleTagCsp;
  const dev = process.env.NODE_ENV === "production" ? "" : " 'unsafe-eval'";
  response.setHeader("Content-Security-Policy", [
    "default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'none'", "form-action 'self'",
    `img-src 'self' data: blob:${tags ? " "+tags.image : ""}`, "font-src 'self' data:", "style-src 'self' 'unsafe-inline'",
    `script-src 'self' 'unsafe-inline'${tags ? " "+tags.script : ""}${dev}`,
    tags ? `connect-src 'self' ws://localhost:* ${tags.connect}` : "connect-src 'self'",
    tags ? `frame-src 'self' ${tags.frame}` : "frame-src 'none'",
    "media-src 'self' blob:", "worker-src 'self' blob:",
  ].join("; "));
}

function boundedBody(request: IncomingMessage, response: ServerResponse, limit: number): boolean {
  const reject = () => {
    response.shouldKeepAlive = false;
    if (!response.headersSent) response.writeHead(413, { Connection: "close" });
    response.once("finish", () => request.destroy());
    response.end();
  };
  const length = request.headers["content-length"];
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) {
    reject(); return false;
  }
  const push = request.push.bind(request);
  let received = 0;
  request.push = (chunk, encoding) => {
    if (chunk !== null) received += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk, encoding);
    if (received > limit) {
      reject(); return false;
    }
    return push(chunk, encoding);
  };
  return true;
}

createServer(async (request, response) => {
  const privateAdminRequest = !config.privateMode && internalConfig.hosts.includes(request.headers.host ?? "")
    && (request.url ?? "").startsWith("/api/internal/admin/");
  let url = normalizeNativeRequest(request, privateAdminRequest ? internalConfig : config);
  secureResponse(response,!url || isPaymentPage(url.pathname));
  if (!url) {
    response.writeHead(400); response.end(); return;
  }
  let decodedPath;
  try { decodedPath = decodeURIComponent(url.pathname); } catch { response.writeHead(400); response.end(); return; }
  const privateAccess = config.privateMode || privateAdminRequest || ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(String(request.headers["x-juro-client-ip"]));
  if (!privateAccess && (decodedPath.startsWith("/api/internal/") || /^\/api\/platform\/admin(?:\/|$)/.test(decodedPath) || /^\/(?:ru|uz|en)\/admin(?:\/|$)/.test(decodedPath))) {
    response.writeHead(404); response.end(); return;
  }
  const domain = routeNativeDomain(url, request.method ?? "GET", config);
  if (domain.status) {
    if (domain.status === 405) response.setHeader("Allow", "GET, HEAD");
    response.writeHead(domain.status); response.end(); return;
  }
  url = domain.url;
  request.url = `${url.pathname}${url.search}`;
  if (!isAuthenticatedPlatformPathReady(url.pathname)) { response.writeHead(404); response.end(); return; }
  if (!boundedBody(request, response, publicApiRequestBodyLimit(url.pathname, request.method ?? "GET") ?? 50 * 1024 * 1024)) return;
  for (const name of Object.keys(request.headers)) {
    if (name === STATUS_ORIGIN_HEADER || name === LAWYER_HOST_REQUEST_HEADER || name === INTERNAL_REQUEST_PATH_HEADER) delete request.headers[name];
  }
  request.headers[INTERNAL_REQUEST_PATH_HEADER] = `${url.pathname}${url.search}`;
  if (domain.lawyerHost) request.headers[LAWYER_HOST_REQUEST_HEADER] = "1";
  if (domain.statusHost) request.headers[STATUS_ORIGIN_HEADER] = url.origin;
  try {
    if (url.pathname.startsWith("/api/internal/admin/")) {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) if (value) headers.set(name, Array.isArray(value) ? value.join(",") : value);
      const webRequest = new Request(url, { method: request.method, headers,
        ...(request.method === "GET" || request.method === "HEAD" ? {} : { body: Readable.toWeb(request), duplex: "half" }) } as RequestInit);
      const result = await handleInternalAdminRequest(webRequest, getSelfHostedRuntime());
      if (result) {
        response.writeHead(result.status, Object.fromEntries(result.headers));
        if (result.body) Readable.fromWeb(result.body as import("node:stream/web").ReadableStream).pipe(response);
        else response.end();
        return;
      }
      response.writeHead(404); response.end(); return;
    }
    if (legacyPracticeSensitivePath(decodeURIComponent(url.pathname))) {
      const sessionHeaders = new Headers();
      if (request.headers.cookie) sessionHeaders.set("cookie", request.headers.cookie);
      const session = await getSessionUser(new Request(url, { headers: sessionHeaders }));
      if (session && await legacyPracticeAccessDenied(session.userId, decodeURIComponent(url.pathname))) {
        response.writeHead(403, { "content-type": "application/json", "cache-control": "private, no-store" });
        response.end(JSON.stringify({ code: "PRACTICE_SCOPE_REQUIRED", error: "Откройте материал через JURO Practice / Open the item in JURO Practice / Materialni JURO Practice orqali oching." }));
        return;
      }
    }
    if(await controlFeatureUnavailable(url.pathname,request.method??"GET")){
      response.writeHead(503,{"content-type":"application/json","cache-control":"no-store"});response.end(JSON.stringify({code:"FEATURE_UNAVAILABLE",error:"Функция временно недоступна."}));return;
    }
    await handle(request, response);
  } catch (error) {
    console.error("Request failed", error instanceof Error ? error.name : "UnknownError");
    if (!response.headersSent) response.writeHead(500);
    response.end();
  }
}).listen(port, "127.0.0.1", () => console.log(`Platform listening on http://127.0.0.1:${port}`));
