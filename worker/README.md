# Dear Mama 訂閱中繼程式

網站「深夜來信」表單 → 這支 Cloudflare Worker → Brevo 雙重確認信。

## 它做什麼
- 驗證 Turnstile（防機器人）、限制同一來源每小時送出次數。
- 只把粗分類送進 Brevo：ROLES、STAGES、NEEDS、LANGUAGE、SOURCE、CONSENT_VERSION、STAGE_UPDATED_AT、FIRSTNAME。
- 預產期與階段細節（孕期、產後月數等）用 AES-GCM 加密，存在我們自己的 D1；email 只存 HMAC 雜湊。
- 退訂：每封信都用 Brevo 內建的退訂連結（Gmail 也會顯示一鍵退訂）。Brevo 透過 webhook 通知後，D1 裡的資料一起刪除；檢舉垃圾信、信箱無效、聯絡人被刪除時也一樣。
- 沒按確認信的資料，30 天後自動刪除。

## 上線步驟（NS 生效後）
1. `npx wrangler d1 create dearmama-subscribers`，把 database_id 填進 wrangler.toml，再執行 `npx wrangler d1 execute dearmama-subscribers --remote --file=schema.sql`。
2. 在 Brevo 建名單「深夜來信」和雙重確認信範本，把 ID 填進 wrangler.toml。
3. 用 `npx wrangler secret put` 存入：BREVO_API_KEY、TURNSTILE_SECRET、DATA_KEY（`openssl rand -base64 32`）、HASH_KEY、WEBHOOK_TOKEN。
4. `npx wrangler deploy`。
5. Brevo → Webhooks（行銷）：網址 `https://<worker>/webhook/brevo/<WEBHOOK_TOKEN>`，勾選 unsubscribe、contact_deleted、spam、hard_bounce、list_addition。
6. 網站 assets/site.js 填 SUBSCRIBE_ENDPOINT，表單加上 Turnstile 小工具。

金鑰不要寫進任何檔案或 commit。

## 測試
`npm test`（Node 22+，用內建 node:sqlite 模擬 D1）
