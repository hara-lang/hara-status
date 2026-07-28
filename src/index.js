const json = (value, init = {}) => new Response(JSON.stringify(value), {
  ...init,
  headers: { "content-type": "application/json; charset=utf-8", ...(init.headers ?? {}) }
});

const text = (body, init = {}) => new Response(body, { ...init, headers: { "content-type": "text/html; charset=utf-8", ...(init.headers ?? {}) } });
const now = () => new Date().toISOString();

export function healthOf(workflows) {
  if (!workflows.length) return "unknown";
  if (workflows.some(({ conclusion }) => ["failure", "timed_out", "cancelled", "action_required"].includes(conclusion))) return "unhealthy";
  if (workflows.some(({ state }) => ["queued", "in_progress", "pending", "requested", "waiting"].includes(state))) return "pending";
  return "healthy";
}

function base64url(bytes) {
  const binary = String.fromCharCode(...bytes);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function pemBytes(pem) {
  const body = pem.replace(/-----[^-]+-----/g, "").replaceAll(/\s/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function appJwt(env) {
  if (!env.GITHUB_APP_PRIVATE_KEY) throw new Error("GitHub App private key is not configured");
  const issued = Math.floor(Date.now() / 1000) - 30;
  const payload = { iat: issued, exp: issued + 540, iss: env.GITHUB_APP_ID };
  const head = base64url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const body = base64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(env.GITHUB_APP_PRIVATE_KEY), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${base64url(new Uint8Array(signature))}`;
}

async function github(url, token, init = {}) {
  const response = await fetch(`https://api.github.com${url}`, {
    ...init,
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "hara-status", ...(init.headers ?? {}) }
  });
  if (!response.ok) throw new Error(`GitHub ${response.status}: ${await response.text()}`);
  return response.json();
}

async function installationToken(env) {
  const jwt = await appJwt(env);
  const installations = await github("/app/installations", jwt);
  const installation = installations.find((item) => item.account?.login === env.GITHUB_ORG);
  if (!installation) throw new Error(`GitHub App is not installed on ${env.GITHUB_ORG}`);
  const issued = await github(`/app/installations/${installation.id}/access_tokens`, jwt, { method: "POST" });
  return issued.token;
}

async function storeRepository(db, repository) {
  await db.prepare(`INSERT INTO repositories (id, full_name, is_private, default_branch, archived, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET full_name=excluded.full_name, is_private=excluded.is_private,
    default_branch=excluded.default_branch, archived=excluded.archived, updated_at=excluded.updated_at`)
    .bind(repository.id, repository.full_name, repository.private ? 1 : 0, repository.default_branch, repository.archived ? 1 : 0, now()).run();
}

async function storeWorkflow(db, repository, workflow, run) {
  const state = run?.status ?? "unknown";
  const conclusion = run?.conclusion ?? null;
  const previous = await db.prepare("SELECT state, conclusion FROM workflow_status WHERE repository_id = ? AND workflow_id = ?").bind(repository.id, workflow.id).first();
  await db.prepare(`INSERT INTO workflow_status (repository_id, workflow_id, workflow_name, state, conclusion, run_id, run_url, started_at, completed_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(repository_id, workflow_id) DO UPDATE SET workflow_name=excluded.workflow_name, state=excluded.state,
    conclusion=excluded.conclusion, run_id=excluded.run_id, run_url=excluded.run_url, started_at=excluded.started_at,
    completed_at=excluded.completed_at, updated_at=excluded.updated_at`)
    .bind(repository.id, workflow.id, workflow.name, state, conclusion, run?.id ?? null, run?.html_url ?? null, run?.run_started_at ?? null, run?.updated_at ?? null, now()).run();
  if (!previous || previous.state !== state || previous.conclusion !== conclusion) {
    await db.prepare("INSERT INTO status_history (repository_id, workflow_id, state, conclusion, observed_at) VALUES (?, ?, ?, ?, ?)")
      .bind(repository.id, workflow.id, state, conclusion, now()).run();
  }
}

export async function reconcile(env) {
  const token = await installationToken(env);
  const installation = await github("/installation/repositories?per_page=100", token);
  for (const repository of installation.repositories.filter((item) => !item.archived)) {
    await storeRepository(env.DB, repository);
    const workflows = await github(`/repos/${repository.full_name}/actions/workflows?per_page=100`, token);
    for (const workflow of workflows.workflows.filter((item) => item.state === "active")) {
      const runs = await github(`/repos/${repository.full_name}/actions/workflows/${workflow.id}/runs?branch=${encodeURIComponent(repository.default_branch)}&per_page=1`, token);
      await storeWorkflow(env.DB, repository, workflow, runs.workflow_runs[0]);
    }
  }
  await env.DB.prepare("DELETE FROM status_history WHERE observed_at < datetime('now', '-90 days')").run();
}

async function publicStatus(env) {
  const rows = await env.DB.prepare(`SELECT r.id, r.full_name, w.workflow_id, w.workflow_name, w.state, w.conclusion, w.run_url, w.started_at, w.completed_at
    FROM repositories r LEFT JOIN workflow_status w ON r.id = w.repository_id
    WHERE r.is_private = 0 AND r.archived = 0 ORDER BY r.full_name, w.workflow_name`).all();
  const repositories = new Map();
  for (const row of rows.results) {
    const item = repositories.get(row.id) ?? { id: row.id, fullName: row.full_name, workflows: [] };
    if (row.workflow_id != null) item.workflows.push({ id: row.workflow_id, name: row.workflow_name, state: row.state, conclusion: row.conclusion, url: row.run_url, startedAt: row.started_at, completedAt: row.completed_at });
    repositories.set(row.id, item);
  }
  const values = [...repositories.values()].map((item) => ({ ...item, health: healthOf(item.workflows) }));
  return { updatedAt: now(), health: healthOf(values.flatMap((item) => item.workflows)), repositories: values };
}

function cookie(request, name) {
  return request.headers.get("cookie")?.split(/;\s*/).find((part) => part.startsWith(`${name}=`))?.slice(name.length + 1);
}

function bytes(value) { return new TextEncoder().encode(value); }
function fromBase64url(value) {
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - value.length % 4) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function hmac(value, secret) {
  const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(value))));
}

async function signed(value, secret) { return `${value}.${await hmac(value, secret)}`; }
async function verified(value, secret) {
  if (!value) return null;
  const split = value.lastIndexOf(".");
  if (split < 1) return null;
  const raw = value.slice(0, split), supplied = value.slice(split + 1), expected = await hmac(raw, secret);
  if (supplied.length !== expected.length) return null;
  let mismatch = 0; for (let i = 0; i < expected.length; i++) mismatch |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
  return mismatch === 0 ? raw : null;
}

async function aesKey(secret) {
  const digest = await crypto.subtle.digest("SHA-256", bytes(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}
async function encrypt(value, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), bytes(value));
  return `${base64url(iv)}.${base64url(new Uint8Array(ciphertext))}`;
}
async function decrypt(value, secret) {
  const [iv, ciphertext] = value.split(".");
  if (!iv || !ciphertext) throw new Error("invalid encrypted session");
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64url(iv) }, await aesKey(secret), fromBase64url(ciphertext)));
}

function sessionCookie(value) { return `hara_status_session=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800`; }
function expiredCookie(name) { return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`; }

async function session(request, env) {
  if (!env.SESSION_ENCRYPTION_KEY) return null;
  const id = await verified(cookie(request, "hara_status_session"), env.SESSION_ENCRYPTION_KEY);
  if (!id) return null;
  const row = await env.DB.prepare("SELECT id, github_login, access_token FROM sessions WHERE id = ? AND expires_at > ?").bind(id, now()).first();
  if (!row) return null;
  try { return { ...row, token: await decrypt(row.access_token, env.SESSION_ENCRYPTION_KEY) }; } catch { return null; }
}

async function privateStatus(request, env) {
  const active = await session(request, env);
  if (!active) return json({ error: "sign in required" }, { status: 401 });
  const rows = await env.DB.prepare(`SELECT r.id, r.full_name, w.workflow_id, w.workflow_name, w.state, w.conclusion, w.run_url, w.started_at, w.completed_at
    FROM repositories r LEFT JOIN workflow_status w ON r.id = w.repository_id WHERE r.is_private = 1 AND r.archived = 0 ORDER BY r.full_name, w.workflow_name`).all();
  const allowed = new Set();
  await Promise.all(rows.results.filter((row, index, all) => index === 0 || all[index - 1].id !== row.id).map(async (row) => {
    try { await github(`/repos/${row.full_name}`, active.token); allowed.add(row.id); } catch { /* user cannot see this repository */ }
  }));
  const repositories = new Map();
  for (const row of rows.results.filter((row) => allowed.has(row.id))) {
    const item = repositories.get(row.id) ?? { id: row.id, fullName: row.full_name, workflows: [] };
    if (row.workflow_id != null) item.workflows.push({ id: row.workflow_id, name: row.workflow_name, state: row.state, conclusion: row.conclusion, url: row.run_url, startedAt: row.started_at, completedAt: row.completed_at });
    repositories.set(row.id, item);
  }
  const values = [...repositories.values()].map((item) => ({ ...item, health: healthOf(item.workflows) }));
  return json({ githubLogin: active.github_login, repositories: values });
}

function page() {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hara Status</title><style>body{margin:0;background:#060b12;color:#e8f6f8;font:16px ui-monospace,monospace}main{max-width:1000px;margin:0 auto;padding:48px 24px}h1{margin:0;color:#62f5e6}.muted{color:#94a8ad}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-top:28px}.card{border:1px solid #23383d;padding:16px;background:#09131b}.healthy{border-color:#32d583}.unhealthy{border-color:#ff477e}.pending{border-color:#f4c95d}.unknown{border-color:#65757b}a{color:#62f5e6}.workflow{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid #1d3035;font-size:13px}</style><main><p class="muted">HARA / BUILD HEALTH</p><h1 id="health">Loading status…</h1><p class="muted" id="updated"></p><p><a href="/auth/github/start">Sign in with GitHub</a> to view private Hara projects you can access.</p><section class="grid" id="repos"></section></main><script>fetch('/api/public/status').then(r=>r.json()).then(s=>{health.textContent=s.health.toUpperCase();updated.textContent='Updated '+new Date(s.updatedAt).toLocaleString();repos.innerHTML=s.repositories.map(r=>'<article class="card '+r.health+'"><strong>'+r.fullName+'</strong><p>'+r.health+'</p>'+r.workflows.map(w=>'<div class="workflow"><span>'+w.name+'</span><a href="'+(w.url||'#')+'">'+(w.conclusion||w.state)+'</a></div>').join('')+'</article>').join('')}).catch(e=>health.textContent='STATUS UNAVAILABLE')</script>`;
}

function stateCookie(value) { return `github_state=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`; }

async function verifyWebhook(request, env) {
  const payload = await request.arrayBuffer();
  const supplied = request.headers.get("x-hub-signature-256")?.replace("sha256=", "");
  if (!supplied || !env.GITHUB_WEBHOOK_SECRET) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.GITHUB_WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, payload));
  const expected = [...digest].map((value) => value.toString(16).padStart(2, "0")).join("");
  if (expected.length !== supplied.length) return false;
  let mismatch = 0; for (let index = 0; index < expected.length; index++) mismatch |= expected.charCodeAt(index) ^ supplied.charCodeAt(index);
  return mismatch === 0;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/") return text(page());
    if (request.method === "GET" && url.pathname === "/api/public/status") return json(await publicStatus(env));
    if (request.method === "GET" && url.pathname === "/api/private/status") return privateStatus(request, env);
    if (request.method === "POST" && url.pathname === "/webhooks/github") {
      if (!(await verifyWebhook(request, env))) return json({ error: "invalid webhook signature" }, { status: 401 });
      ctx.waitUntil(reconcile(env)); return json({ accepted: true }, { status: 202 });
    }
    if (request.method === "GET" && url.pathname === "/auth/github/start") {
      if (!env.SESSION_ENCRYPTION_KEY || !env.GITHUB_CLIENT_SECRET) return text("GitHub login is not enabled yet.", { status: 503 });
      const state = crypto.randomUUID();
      const redirect = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(env.GITHUB_CLIENT_ID)}&state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(`${url.origin}/auth/github/callback`)}`;
      return new Response(null, { status: 302, headers: { location: redirect, "set-cookie": stateCookie(await signed(state, env.SESSION_ENCRYPTION_KEY)) } });
    }
    if (request.method === "GET" && url.pathname === "/auth/github/callback") {
      const state = await verified(cookie(request, "github_state"), env.SESSION_ENCRYPTION_KEY ?? "");
      if (!state || state !== url.searchParams.get("state") || !url.searchParams.get("code")) return text("Invalid GitHub login state.", { status: 400 });
      const exchanged = await fetch("https://github.com/login/oauth/access_token", { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code: url.searchParams.get("code"), redirect_uri: `${url.origin}/auth/github/callback` }) });
      const oauth = await exchanged.json();
      if (!exchanged.ok || !oauth.access_token) return text("GitHub login could not be completed.", { status: 502 });
      const user = await github("/user", oauth.access_token);
      const id = crypto.randomUUID(), expires = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
      await env.DB.prepare("INSERT INTO sessions (id, github_login, access_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, user.login, await encrypt(oauth.access_token, env.SESSION_ENCRYPTION_KEY), expires, now()).run();
      const headers = new Headers({ location: "/" });
      headers.append("set-cookie", sessionCookie(await signed(id, env.SESSION_ENCRYPTION_KEY)));
      headers.append("set-cookie", expiredCookie("github_state"));
      return new Response(null, { status: 302, headers });
    }
    if (request.method === "POST" && url.pathname === "/auth/logout") {
      const id = await verified(cookie(request, "hara_status_session"), env.SESSION_ENCRYPTION_KEY ?? "");
      if (id) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
      return new Response(null, { status: 204, headers: { "set-cookie": expiredCookie("hara_status_session") } });
    }
    return json({ error: "not found" }, { status: 404 });
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(reconcile(env)); }
};
