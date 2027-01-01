-- Dear Mama 訂閱中繼程式的資料表（Cloudflare D1）
-- 只存 Brevo 不該存的資料：預產期與階段細節，一律加密；email 只存 HMAC 雜湊，不存明文。

CREATE TABLE IF NOT EXISTS subscriber_private (
  email_hash      TEXT PRIMARY KEY,          -- HMAC-SHA256(小寫 email)
  payload_enc     TEXT NOT NULL,             -- AES-GCM 加密的 JSON：{ due_date | due_month, child_births, stage_details }
  consent_version TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending', -- pending（等確認信）/ confirmed
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

-- 簡單的送出次數限制（每個來源 IP 雜湊每小時最多 N 次）
CREATE TABLE IF NOT EXISTS rate_limit (
  ip_hash    TEXT NOT NULL,
  hour       TEXT NOT NULL,
  count      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip_hash, hour)
);
