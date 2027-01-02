// 執行：cd worker && npm test   （Node 22+，用內建 node:sqlite 模擬 D1）
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { cleanInput, encryptJSON, decryptJSON, hmac, cleanup, reconcile, brevoAttributes } from "../src/index.js";

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  return {
    raw: db,
    prepare(sql) {
      const conv = sql.replace(/\?(\d+)/g, "?$1");
      return {
        all: async () => ({ results: db.prepare(conv).all() }),
        bind(...args) {
          const st = db.prepare(conv);
          return {
            run: async () => { const r = st.run(...args); return { meta: { changes: Number(r.changes) } }; },
            first: async () => st.get(...args) ?? null
          };
        }
      };
    }
  };
}

let env, calls;
const key = Buffer.alloc(32, 7).toString("base64");

beforeEach(() => {
  env = {
    DB: fakeD1(),
    ALLOWED_ORIGINS: "https://dearmama.tw",
    BREVO_API_KEY: "test-key",
    TURNSTILE_SECRET: "ts",
    DATA_KEY: key,
    HASH_KEY: "hash-key",
    WEBHOOK_TOKEN: "hook123",
    BREVO_LIST_ID: "7",
    BREVO_DOI_TEMPLATE_ID: "3",
    REDIRECT_URL_ZH: "https://dearmama.tw/letter/thanks/",
    REDIRECT_URL_EN: "https://dearmama.tw/en/letter/thanks/",
    LANGUAGE_VALUES: '{"zh-Hant":1,"en":2}',
    RATE_LIMIT_PER_HOUR: "3",
    PENDING_TTL_DAYS: "30"
  };
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("turnstile")) {
      const tok = init.body.get("response");
      return new Response(JSON.stringify({ success: tok === "good" }));
    }
    if (String(url).includes("brevo")) {
      const b = JSON.parse(init.body);
      if (b.email === "dup@example.com") return new Response(JSON.stringify({ code: "duplicate_parameter" }), { status: 400 });
      if (b.email === "fail@example.com") return new Response(JSON.stringify({ code: "unauthorized" }), { status: 401 });
      return new Response(null, { status: 201 });
    }
    throw new Error("unexpected fetch " + url);
  };
});

const inDays = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const good = (over = {}) => Object.assign({
  email: "Mama@Example.com", display_name: "小美", language: "zh-Hant",
  roles: ["woman"], stages: ["pregnant"], needs: ["body", "support"],
  stage_details: { trimester: "t2" }, consent: true, consent_version: "v1",
  due_date: inDays(100), dates_consent: true, source: "home#letter", turnstile_token: "good"
}, over);

function post(body, origin = "https://dearmama.tw", ip = "1.2.3.4") {
  return worker.fetch(new Request("https://w.example/subscribe", {
    method: "POST", headers: { origin, "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(body)
  }), env);
}

test("成功訂閱：Brevo 只收粗分類，預產期加密存在 D1", async () => {
  const r = await post(good());
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  const brevo = calls.find(c => c.url.includes("brevo"));
  assert.equal(brevo.init.headers["api-key"], "test-key");
  const sent = JSON.parse(brevo.init.body);
  assert.equal(sent.email, "mama@example.com");
  assert.deepEqual(sent.includeListIds, [7]);
  assert.equal(sent.templateId, 3);
  assert.deepEqual(sent.attributes.ROLES, ["woman"]);
  assert.deepEqual(sent.attributes.NEEDS, ["body", "support"]);
  assert.equal(sent.attributes.LANGUAGE, 1);
  assert.equal(sent.attributes.FIRSTNAME, "小美");
  const flat = JSON.stringify(sent);
  assert.ok(!flat.includes("due") && !flat.includes("t2") && !flat.includes(inDays(100)), "Brevo 不能收到預產期或孕期");
  const row = env.DB.raw.prepare("SELECT * FROM subscriber_private").get();
  assert.equal(row.email_hash, await hmac("hash-key", "email:mama@example.com"));
  assert.ok(!row.payload_enc.includes(inDays(100)), "D1 裡不能是明文");
  assert.deepEqual(await decryptJSON(env, row.payload_enc), { due_date: inDays(100), child_births: [], stage_details: { trimester: "t2" } });
  assert.equal(row.status, "pending");
  assert.equal(r.headers.get("access-control-allow-origin"), "https://dearmama.tw");
});

test("沒填預產期也沒有細節：D1 不存任何東西", async () => {
  const r = await post(good({ due_date: "", dates_consent: false, stage_details: {} }));
  assert.equal(r.status, 200);
  assert.equal(env.DB.raw.prepare("SELECT count(*) c FROM subscriber_private").get().c, 0);
});

test("預產期沒勾同意就拒收", async () => {
  const r = await post(good({ dates_consent: false }));
  assert.equal(r.status, 400);
  assert.deepEqual((await r.json()).fields, ["dates_consent"]);
});

const ym = n => { const d = new Date(Date.now() + 8 * 3600000); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 7); };

test("孩子出生年月：加密存 D1、Brevo 看不到、去重排序", async () => {
  const r = await post(good({ due_date: "", stages: ["postpartum", "parenting"], stage_details: {}, child_births: [ym(-3), ym(-40), ym(-3)] }));
  assert.equal(r.status, 200);
  const sent = calls.find(c => c.url.includes("brevo")).init.body;
  assert.ok(!sent.includes(ym(-3)) && !sent.includes("child"), "Brevo 不能收到出生年月");
  const row = env.DB.raw.prepare("SELECT * FROM subscriber_private").get();
  assert.deepEqual((await decryptJSON(env, row.payload_enc)).child_births, [ym(-40), ym(-3)].sort());
});

test("孩子出生年月：沒勾同意、未來月份、完整日期、超過 3 筆都拒收", async () => {
  assert.deepEqual(cleanInput(good({ due_date: "", dates_consent: false, child_births: [ym(-2)] })).errors, ["dates_consent"]);
  assert.deepEqual(cleanInput(good({ child_births: [ym(1)] })).errors, ["child_births"]);
  assert.deepEqual(cleanInput(good({ child_births: ["2025-05-03"] })).errors, ["child_births"]);
  assert.deepEqual(cleanInput(good({ child_births: [ym(-1), ym(-2), ym(-3), ym(-4)] })).errors, ["child_births"]);
  assert.deepEqual(cleanInput(good({ child_births: [ym(-12 * 19)] })).errors, ["child_births"]);
  assert.deepEqual(cleanInput(good({ due_date_consent: true, dates_consent: undefined })).errors, [], "舊欄位名稱仍可用");
});

test("驗證：email、必選、同意、預產期範圍", async () => {
  const { errors } = cleanInput({ email: "x", roles: [], stages: ["bad"], needs: [], consent: "yes", due_date: "2020-01-01" });
  assert.deepEqual(errors.sort(), ["consent", "consent_version", "due_date", "email", "needs", "roles", "stages"].sort());
  assert.deepEqual(cleanInput(good({ due_date: "2026-02-30" })).errors, ["due_date"]);
  assert.deepEqual(cleanInput(good({ roles: ["woman", "hacker", "woman"] })).data.roles, ["woman"]);
  assert.equal(cleanInput(good({ source: "<script>x" })).data.source, "scriptx");
  assert.deepEqual(cleanInput(good({ stage_details: { trimester: "t9", child_age: ["1_3", "x"], evil: "1" } })).data.details, { child_age: ["1_3"] });
});

test("Turnstile 失敗不會呼叫 Brevo，也不存資料", async () => {
  const r = await post(good({ turnstile_token: "bad" }));
  assert.equal(r.status, 400);
  assert.ok(!calls.some(c => c.url.includes("brevo")));
  assert.equal(env.DB.raw.prepare("SELECT count(*) c FROM subscriber_private").get().c, 0);
});

test("不在名單上的網站來源被拒絕", async () => {
  const r = await post(good(), "https://evil.example");
  assert.equal(r.status, 403);
  assert.equal(calls.length, 0);
});

test("CORS 預檢", async () => {
  const r = await worker.fetch(new Request("https://w.example/subscribe", { method: "OPTIONS", headers: { origin: "https://dearmama.tw" } }), env);
  assert.equal(r.status, 204);
  assert.match(r.headers.get("access-control-allow-methods"), /POST/);
});

test("同一個 IP 一小時超過上限就擋下", async () => {
  for (let i = 0; i < 3; i++) assert.equal((await post(good({ email: `a${i}@example.com` }))).status, 200);
  assert.equal((await post(good({ email: "a9@example.com" }))).status, 429);
  assert.equal((await post(good({ email: "b@example.com" }), undefined, "5.6.7.8")).status, 200);
});

test("已訂閱者重複送出：回成功，不透露", async () => {
  assert.equal((await post(good({ email: "dup@example.com" }))).status, 200);
});

test("Brevo 失敗回 502", async () => {
  const r = await post(good({ email: "fail@example.com" }));
  assert.equal(r.status, 502);
});

function hook(body, token = "hook123") {
  return worker.fetch(new Request("https://w.example/webhook/brevo/" + token, { method: "POST", body: JSON.stringify(body) }), env);
}

test("確認信按下後（list_addition）標記 confirmed", async () => {
  await post(good());
  await hook({ event: "list_addition", email: "mama@example.com", list_id: [7] });
  assert.equal(env.DB.raw.prepare("SELECT status FROM subscriber_private").get().status, "confirmed");
});

test("確認訂閱後寄一封不含個資的通知到節目信箱，只寄一次", async () => {
  env.NOTIFY_EMAIL = "show@example.com";
  await post(good());
  calls = [];
  await hook({ event: "list_addition", email: "mama@example.com", list_id: [7] });
  await hook({ event: "list_addition", email: "mama@example.com", list_id: [7] });
  const n = calls.filter(c => c.url.includes("/smtp/email"));
  assert.equal(n.length, 1);
  const b = JSON.parse(n[0].init.body);
  assert.equal(b.to[0].email, "show@example.com");
  assert.ok(b.subject.startsWith("【新訂閱】"));
  assert.ok(!n[0].init.body.includes("mama@example.com"));
  env.NOTIFY_EMAIL = "";
});

test("退訂：Brevo 通知後，預產期資料一起刪除", async () => {
  await post(good());
  const r = await hook({ event: "unsubscribe", email: "MAMA@example.com", list_id: [7] });
  assert.equal(r.status, 200);
  assert.equal(env.DB.raw.prepare("SELECT count(*) c FROM subscriber_private").get().c, 0);
});

test("聯絡人被刪除也一起刪", async () => {
  await post(good());
  await hook({ event: "contact_deleted", email: "mama@example.com" });
  assert.equal(env.DB.raw.prepare("SELECT count(*) c FROM subscriber_private").get().c, 0);
});

test("webhook 暗號錯誤：404，不動資料", async () => {
  await post(good());
  const r = await hook({ event: "unsubscribe", email: "mama@example.com" }, "wrong");
  assert.equal(r.status, 404);
  assert.equal(env.DB.raw.prepare("SELECT count(*) c FROM subscriber_private").get().c, 1);
});

test("每日清理：未確認超過期限刪除，已確認保留", async () => {
  const old = new Date(Date.now() - 31 * 86400000).toISOString();
  const p = await encryptJSON(env, { due_date: null });
  env.DB.raw.prepare("INSERT INTO subscriber_private VALUES ('a', ?, 'v1', 'pending', ?, ?)").run(p, old, old);
  env.DB.raw.prepare("INSERT INTO subscriber_private VALUES ('b', ?, 'v1', 'confirmed', ?, ?)").run(p, old, old);
  env.DB.raw.prepare("INSERT INTO subscriber_private VALUES ('c', ?, 'v1', 'pending', ?, ?)").run(p, new Date().toISOString(), new Date().toISOString());
  await cleanup(env);
  const left = env.DB.raw.prepare("SELECT email_hash FROM subscriber_private ORDER BY 1").all().map(r => r.email_hash);
  assert.deepEqual(left, ["b", "c"]);
});

test("英文訂閱者導向英文感謝頁、語言編號 2", async () => {
  await post(good({ language: "en" }));
  const sent = JSON.parse(calls.find(c => c.url.includes("brevo")).init.body);
  assert.equal(sent.redirectionUrl, "https://dearmama.tw/en/letter/thanks/");
  assert.equal(brevoAttributes(env, cleanInput(good({ language: "en" })).data).LANGUAGE, 2);
});

test("每日對帳：已退訂、封鎖或不在名單的人，已確認資料刪除；仍訂閱的保留", async () => {
  const p = await encryptJSON(env, { due_date: null });
  const now = new Date().toISOString();
  for (const [e, st] of [["keep@example.com", "confirmed"], ["unsub@example.com", "confirmed"], ["black@example.com", "confirmed"], ["gone@example.com", "confirmed"], ["new@example.com", "pending"]]) {
    env.DB.raw.prepare("INSERT INTO subscriber_private VALUES (?, ?, 'v1', ?, ?, ?)").run(await hmac(env.HASH_KEY, "email:" + e), p, st, now, now);
  }
  globalThis.fetch = async (url) => {
    calls.push({ url: String(url) });
    return new Response(JSON.stringify({ contacts: [
      { email: "Keep@example.com", emailBlacklisted: false, listUnsubscribed: [] },
      { email: "unsub@example.com", emailBlacklisted: false, listUnsubscribed: [7] },
      { email: "black@example.com", emailBlacklisted: true }
    ] }));
  };
  const r = await reconcile(env);
  assert.equal(r.removed, 3);
  const left = env.DB.raw.prepare("SELECT status FROM subscriber_private ORDER BY status").all().map(x => x.status);
  assert.deepEqual(left, ["confirmed", "pending"]);
  assert.ok(calls[0].url.includes("/contacts/lists/7/contacts"));
});

test("每日對帳：Brevo 查詢失敗時一筆都不刪", async () => {
  const p = await encryptJSON(env, { due_date: null });
  const now = new Date().toISOString();
  env.DB.raw.prepare("INSERT INTO subscriber_private VALUES ('x', ?, 'v1', 'confirmed', ?, ?)").run(p, now, now);
  globalThis.fetch = async () => new Response("err", { status: 500 });
  const r = await reconcile(env);
  assert.equal(r.skipped, true);
  assert.equal(env.DB.raw.prepare("SELECT count(*) c FROM subscriber_private").get().c, 1);
});

test("預產期過後 3 個月只留預產年月", async () => {
  const mod = await import("../src/index.js");
  const old = "2020-05-10";
  const enc1 = await mod.encryptJSON(env, { due_date: old, child_births: [], stage_details: {} });
  const future = new Date(Date.now() + 100 * 86400000).toISOString().slice(0, 10);
  const enc2 = await mod.encryptJSON(env, { due_date: future, child_births: [], stage_details: {} });
  const now = new Date().toISOString();
  env.DB.raw.prepare("INSERT INTO subscriber_private (email_hash, payload_enc, consent_version, status, created_at, updated_at) VALUES (?, ?, 'v', 'confirmed', ?, ?)").run("a", enc1, now, now);
  env.DB.raw.prepare("INSERT INTO subscriber_private (email_hash, payload_enc, consent_version, status, created_at, updated_at) VALUES (?, ?, 'v', 'confirmed', ?, ?)").run("b", enc2, now, now);
  const r = await mod.trimDueDates(env);
  assert.equal(r.trimmed, 1);
  const a = await mod.decryptJSON(env, env.DB.raw.prepare("SELECT payload_enc FROM subscriber_private WHERE email_hash='a'").get().payload_enc);
  assert.equal(a.due_date, undefined);
  assert.equal(a.due_month, "2020-05");
  const b = await mod.decryptJSON(env, env.DB.raw.prepare("SELECT payload_enc FROM subscriber_private WHERE email_hash='b'").get().payload_enc);
  assert.equal(b.due_date, future);
});
