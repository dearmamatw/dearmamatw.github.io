/**
 * Dear Mama 訂閱中繼程式（Cloudflare Worker）
 *
 * 網站表單 → 這支程式 → Brevo 雙重確認信
 *
 * 原則：
 * - Brevo 金鑰只在這裡（Cloudflare secret），網站程式碼看不到。
 * - Brevo 只收粗分類（角色、階段、需求、語言、來源、同意版本）。
 * - 預產期、孩子出生年月（只有年月）與階段細節加密存在我們自己的 D1，email 只存雜湊。
 * - 退訂用 Brevo 每封信內建的退訂連結；Brevo 通知我們後，自己的資料也一併刪除。
 * - 沒按確認信的資料，PENDING_TTL_DAYS（7）天後自動刪除。
 */

export const CODES = {
  roles: ["woman", "man", "partner", "family_friend", "professional", "other", "undisclosed"],
  stages: ["considering", "preparing", "pregnant", "postpartum", "parenting", "self", "supporter", "unsure"],
  needs: ["body", "emotion", "growth", "partner", "parenting", "family", "support", "career", "finance", "other", "exploring"],
  languages: ["zh-Hant", "en"],
  details: {
    plan: ["has_plan", "thinking"],
    prep_phase: ["starting", "trying"],
    trimester: ["t1", "t2", "t3"],
    pp_months: ["0_3", "4_6", "7_11"],
    child_age: ["1_3", "3_6", "6_12", "12_plus"],
    support_offer: ["share", "events", "pro"]
  }
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const enc = new TextEncoder();

/* ---------- 小工具 ---------- */

function json(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ "content-type": "application/json; charset=utf-8" }, cors || {})
  });
}

function corsHeaders(request, env) {
  const origin = request.headers.get("origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    "vary": "origin"
  };
}

function b64(buf) {
  let s = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function unb64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export async function hmac(key, text) {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(text));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}

async function aesKey(env) {
  const raw = unb64(env.DATA_KEY || "");
  if (raw.length !== 32) throw new Error("DATA_KEY must be 32 bytes base64");
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptJSON(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(JSON.stringify(obj)));
  return b64(iv) + "." + b64(ct);
}

export async function decryptJSON(env, str) {
  const [iv, ct] = str.split(".");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(env), unb64(ct));
  return JSON.parse(new TextDecoder().decode(pt));
}

const today = () => new Date().toISOString().slice(0, 10);

/* ---------- 驗證輸入 ---------- */

function pick(list, allowed) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter(v => typeof v === "string" && allowed.includes(v)))];
}

function validDueDate(s) {
  if (s == null || s === "") return null;
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const d = new Date(s + "T00:00:00Z");
  if (isNaN(d) || d.toISOString().slice(0, 10) !== s) return undefined;
  const now = Date.now(), day = 86400000;
  // 合理範圍：一年前（產後）到 10 個月後
  if (d.getTime() < now - 366 * day || d.getTime() > now - day + 310 * day) return undefined;
  return s;
}

// 孩子出生年月：最多 3 筆，格式 YYYY-MM，不晚於本月、不早於 18 年前（只收年月，不收日）
function validChildBirths(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > 3) return undefined;
  const now = new Date(Date.now() + 8 * 3600000); // 台北時間
  const cur = now.getUTCFullYear() * 12 + now.getUTCMonth() + 1;
  const out = [];
  for (const v of list) {
    if (typeof v !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(v)) return undefined;
    const [y, m] = v.split("-").map(Number);
    const n = y * 12 + m;
    if (n > cur || n < cur - 18 * 12) return undefined;
    if (!out.includes(v)) out.push(v);
  }
  return out.sort();
}

export function cleanInput(body) {
  const errors = [];
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!EMAIL_RE.test(email) || email.length > 254) errors.push("email");

  const roles = pick(body.roles, CODES.roles);
  const stages = pick(body.stages, CODES.stages);
  const needs = pick(body.needs, CODES.needs);
  if (!roles.length) errors.push("roles");
  if (!stages.length) errors.push("stages");
  if (!needs.length) errors.push("needs");

  if (body.consent !== true) errors.push("consent");
  const consentVersion = typeof body.consent_version === "string" ? body.consent_version.slice(0, 40) : "";
  if (!consentVersion) errors.push("consent_version");

  const dueDate = validDueDate(body.due_date);
  if (dueDate === undefined) errors.push("due_date");
  const childBirths = validChildBirths(body.child_births);
  if (childBirths === undefined) errors.push("child_births");
  // 只有勾了日期同意，才收預產期與孩子出生年月（due_date_consent 為舊名稱）
  const datesConsent = body.dates_consent === true || body.due_date_consent === true;
  if ((dueDate || (childBirths && childBirths.length)) && !datesConsent) errors.push("dates_consent");

  const details = {};
  const raw = body.stage_details && typeof body.stage_details === "object" ? body.stage_details : {};
  for (const [k, allowed] of Object.entries(CODES.details)) {
    const v = raw[k];
    if (Array.isArray(v)) { const p = pick(v, allowed); if (p.length) details[k] = p; }
    else if (typeof v === "string" && allowed.includes(v)) details[k] = v;
  }

  return {
    errors,
    data: {
      email,
      name: typeof body.display_name === "string" ? body.display_name.trim().slice(0, 40) : "",
      language: CODES.languages.includes(body.language) ? body.language : "zh-Hant",
      roles, stages, needs,
      source: typeof body.source === "string" ? body.source.replace(/[^\w\-\/.#]/g, "").slice(0, 80) : "",
      consentVersion,
      dueDate,
      childBirths: childBirths || [],
      details
    }
  };
}

/* ---------- 外部服務 ---------- */

async function verifyTurnstile(env, token, ip) {
  if (!token) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const j = await r.json().catch(() => ({}));
  return j.success === true;
}

export function brevoAttributes(env, d) {
  const langMap = JSON.parse(env.LANGUAGE_VALUES || "{}");
  const attrs = {
    ROLES: d.roles,
    STAGES: d.stages,
    NEEDS: d.needs,
    SOURCE: d.source || "website",
    CONSENT_VERSION: d.consentVersion,
    STAGE_UPDATED_AT: today()
  };
  if (langMap[d.language] != null) attrs.LANGUAGE = langMap[d.language];
  if (d.name) attrs.FIRSTNAME = d.name;
  return attrs;
}

async function sendDoubleOptIn(env, d) {
  const body = {
    email: d.email,
    attributes: brevoAttributes(env, d),
    includeListIds: [Number(env.BREVO_LIST_ID)],
    templateId: Number(env.BREVO_DOI_TEMPLATE_ID),
    redirectionUrl: d.language === "en" ? env.REDIRECT_URL_EN : env.REDIRECT_URL_ZH
  };
  const r = await fetch("https://api.brevo.com/v3/contacts/doubleOptinConfirmation", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", "accept": "application/json" },
    body: JSON.stringify(body)
  });
  if (r.status === 201 || r.status === 204) return { ok: true };
  const j = await r.json().catch(() => ({}));
  // 已經是訂閱者：不透露這件事，當成成功
  if (j.code === "duplicate_parameter") return { ok: true };
  return { ok: false, status: r.status, code: j.code };
}

// 有人按下確認信後，寄一封通知到節目信箱。信裡不放 Email、預產期或任何個人資料。
export async function notifyNewSubscriber(env) {
  const to = env.NOTIFY_EMAIL === undefined ? "dearmama.tw@gmail.com" : env.NOTIFY_EMAIL;
  if (!to || !env.BREVO_API_KEY) return { skipped: true };
  const when = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 16).replace("T", " ");
  const r = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": env.BREVO_API_KEY, "content-type": "application/json", "accept": "application/json" },
    body: JSON.stringify({
      sender: { name: "深夜來信通知", email: env.NOTIFY_SENDER || "letter@dearmama.tw" },
      to: [{ email: to }],
      subject: "【新訂閱】深夜來信多了一位新朋友",
      textContent: "有一位新朋友剛剛按下確認信，開始收深夜來信了（" + when + " 台北時間）。\n\n為了保護訂閱者，這封通知不附任何個人資料。想看名單請到 Brevo 後台的「深夜來信」名單。",
      tags: ["notify"]
    })
  }).catch(() => null);
  return { ok: !!(r && r.ok) };
}

/* ---------- 限流 ---------- */

async function overLimit(env, ip) {
  if (!env.DB || !ip) return false;
  const ipHash = await hmac(env.HASH_KEY, "ip:" + ip);
  const hour = new Date().toISOString().slice(0, 13);
  await env.DB.prepare(
    "INSERT INTO rate_limit (ip_hash, hour, count) VALUES (?1, ?2, 1) ON CONFLICT(ip_hash, hour) DO UPDATE SET count = count + 1"
  ).bind(ipHash, hour).run();
  const row = await env.DB.prepare("SELECT count FROM rate_limit WHERE ip_hash = ?1 AND hour = ?2").bind(ipHash, hour).first();
  return row && row.count > Number(env.RATE_LIMIT_PER_HOUR || 5);
}

/* ---------- 路由 ---------- */

async function handleSubscribe(request, env, cors) {
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: "bad_json" }, 400, cors); }

  const ip = request.headers.get("cf-connecting-ip") || "";
  if (await overLimit(env, ip)) return json({ ok: false, error: "too_many" }, 429, cors);
  if (!(await verifyTurnstile(env, body.turnstile_token, ip))) return json({ ok: false, error: "turnstile" }, 400, cors);

  const { errors, data } = cleanInput(body);
  if (errors.length) return json({ ok: false, error: "invalid", fields: errors }, 400, cors);

  // 預產期／階段細節 → 只存在我們自己的 D1（加密）
  const emailHash = await hmac(env.HASH_KEY, "email:" + data.email);
  const hasPrivate = data.dueDate || data.childBirths.length || Object.keys(data.details).length;
  if (hasPrivate) {
    const payload = await encryptJSON(env, { due_date: data.dueDate, child_births: data.childBirths, stage_details: data.details });
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO subscriber_private (email_hash, payload_enc, consent_version, status, created_at, updated_at)
       VALUES (?1, ?2, ?3, 'pending', ?4, ?4)
       ON CONFLICT(email_hash) DO UPDATE SET payload_enc = ?2, consent_version = ?3, updated_at = ?4`
    ).bind(emailHash, payload, data.consentVersion, now).run();
  }

  const res = await sendDoubleOptIn(env, data);
  if (!res.ok) {
    console.log("brevo_error", res.status, res.code); // 不記錄 email
    return json({ ok: false, error: "upstream" }, 502, cors);
  }
  return json({ ok: true }, 200, cors);
}

async function handleWebhook(request, env, token) {
  if (!env.WEBHOOK_TOKEN || token !== env.WEBHOOK_TOKEN) return new Response("not found", { status: 404 });
  let ev;
  try { ev = await request.json(); } catch { return new Response("bad json", { status: 400 }); }
  const events = Array.isArray(ev) ? ev : [ev];
  for (const e of events) {
    if (!e || typeof e.email !== "string") continue;
    const emailHash = await hmac(env.HASH_KEY, "email:" + e.email.trim().toLowerCase());
    if (e.event === "unsubscribe" || e.event === "contact_deleted" || e.event === "spam" || e.event === "hard_bounce") {
      // 退訂、刪除、檢舉、無效信箱：我們自己的資料也一起刪掉
      await env.DB.prepare("DELETE FROM subscriber_private WHERE email_hash = ?1").bind(emailHash).run();
    } else if (e.event === "list_addition") {
      const lists = Array.isArray(e.list_id) ? e.list_id.map(Number) : [];
      if (lists.includes(Number(env.BREVO_LIST_ID))) {
        const up = await env.DB.prepare("UPDATE subscriber_private SET status = 'confirmed', updated_at = ?2 WHERE email_hash = ?1 AND status != 'confirmed'")
          .bind(emailHash, new Date().toISOString()).run();
        if (up && up.meta && up.meta.changes > 0) await notifyNewSubscriber(env);
      }
    }
  }
  return new Response("ok");
}

export async function cleanup(env) {
  const days = Number(env.PENDING_TTL_DAYS || 7);
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  await env.DB.prepare("DELETE FROM subscriber_private WHERE status = 'pending' AND created_at < ?1").bind(cutoff).run();
  const hourCut = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 13);
  await env.DB.prepare("DELETE FROM rate_limit WHERE hour < ?1").bind(hourCut).run();
}

// ---------- 每日對帳：Brevo 名單裡已經不在的人，資料一起刪 ----------
// 從自動化寄出的信（例如歡迎信）退訂時，Brevo 不會送 webhook，
// 所以每天比對一次：已確認的資料，若對應的人已不在名單、已退訂或被封鎖，就刪除。

export async function reconcile(env) {
  if (!env.DB || !env.BREVO_API_KEY || !env.HASH_KEY) return { skipped: true };
  const list = Number(env.BREVO_LIST_ID);
  const active = new Set();
  const PAGE = 500;
  for (let offset = 0; offset <= 200000; offset += PAGE) {
    const r = await fetch(`https://api.brevo.com/v3/contacts/lists/${list}/contacts?limit=${PAGE}&offset=${offset}`, {
      headers: { "api-key": env.BREVO_API_KEY, "accept": "application/json" }
    });
    if (!r.ok) return { skipped: true, status: r.status }; // 查不到就什麼都不刪
    const j = await r.json().catch(() => null);
    if (!j || !Array.isArray(j.contacts)) return { skipped: true };
    for (const c of j.contacts) {
      if (!c || typeof c.email !== "string" || c.emailBlacklisted) continue;
      if (Array.isArray(c.listUnsubscribed) && c.listUnsubscribed.map(Number).includes(list)) continue;
      active.add(await hmac(env.HASH_KEY, "email:" + c.email.trim().toLowerCase()));
    }
    if (j.contacts.length < PAGE) break;
  }
  const res = await env.DB.prepare("SELECT email_hash FROM subscriber_private WHERE status = 'confirmed'").all();
  let removed = 0;
  for (const row of (res && res.results) || []) {
    if (!active.has(row.email_hash)) {
      await env.DB.prepare("DELETE FROM subscriber_private WHERE email_hash = ?1").bind(row.email_hash).run();
      removed++;
    }
  }
  return { removed };
}

// ---------- 預產期縮減：預產期過後 N 個月（預設 3），只留「預產年月」 ----------
// 完整日期刪掉，留下的年月用來算寶寶月齡（早產兒也照預產期算矯正年齡）。
export async function trimDueDates(env) {
  if (!env.DB || !env.DATA_KEY) return { skipped: true };
  const keep = Number(env.DUE_DATE_KEEP_MONTHS || 3);
  const now = new Date(Date.now() + 8 * 3600000); // 台北時間
  const today = now.toISOString().slice(0, 10);
  const res = await env.DB.prepare("SELECT email_hash, payload_enc FROM subscriber_private WHERE payload_enc IS NOT NULL").all();
  let trimmed = 0;
  for (const row of (res && res.results) || []) {
    let data;
    try { data = await decryptJSON(env, row.payload_enc); } catch { continue; }
    if (!data || typeof data.due_date !== "string") continue;
    const d = new Date(data.due_date + "T00:00:00Z");
    if (isNaN(d)) continue;
    d.setUTCMonth(d.getUTCMonth() + keep);
    if (d.toISOString().slice(0, 10) > today) continue;
    const next = { ...data, due_month: data.due_date.slice(0, 7) };
    delete next.due_date;
    const enc = await encryptJSON(env, next);
    await env.DB.prepare("UPDATE subscriber_private SET payload_enc = ?2, updated_at = ?3 WHERE email_hash = ?1")
      .bind(row.email_hash, enc, new Date().toISOString()).run();
    trimmed++;
  }
  return { trimmed };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const wh = url.pathname.match(/^\/webhook\/brevo\/([\w-]+)$/);
    if (wh && request.method === "POST") return handleWebhook(request, env, wh[1]);

    if (url.pathname === "/subscribe") {
      const cors = corsHeaders(request, env);
      if (!cors) return json({ ok: false, error: "origin" }, 403);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (request.method === "POST") return handleSubscribe(request, env, cors);
      return json({ ok: false, error: "method" }, 405, cors);
    }
    return new Response("not found", { status: 404 });
  },
  async scheduled(_event, env) {
    await cleanup(env);
    await reconcile(env);
    await trimDueDates(env);
  }
};
