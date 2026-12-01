/**
 * PM2 process file for customer-agent (production).
 *
 * Server pe `.env` mein yeh zaroori hain:
 *   DATABASE_URL=mysql://USER:PASSWORD@127.0.0.1:3306/customer_agent
 *   SHOPIFY_APP_URL=https://customer.softheight.org
 *   SHOPIFY_API_KEY=...
 *   SHOPIFY_API_SECRET=...
 *   SCOPES=...
 *
 * First time:
 *   npm ci && npm run setup && npm run build
 *   pm2 start ecosystem.config.cjs --env production
 *
 * Later:
 *   pm2 restart customer-agent --update-env
 *   pm2 logs customer-agent
 */
const fs = require("fs");
const path = require("path");

function loadEnvFile(filename) {
  const filePath = path.join(__dirname, filename);
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

const fileEnv = {
  ...loadEnvFile(".env"),
  ...loadEnvFile(".env.production"),
};

const shopifyAppUrl =
  fileEnv.SHOPIFY_APP_URL ||
  process.env.SHOPIFY_APP_URL ||
  "https://customer.softheight.org";

if (!fileEnv.SHOPIFY_APP_URL && !process.env.SHOPIFY_APP_URL) {
  console.warn(
    "[pm2] SHOPIFY_APP_URL missing in .env — using fallback:",
    shopifyAppUrl,
  );
}

const baseEnv = {
  NODE_ENV: "production",
  PORT: fileEnv.PORT || process.env.PORT || "3000",
  ...fileEnv,
  SHOPIFY_APP_URL: shopifyAppUrl,
};

module.exports = {
  apps: [
    {
      name: "customer-agent",
      cwd: __dirname,
      script: "npm",
      args: "run start",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
      time: true,
      env: baseEnv,
      env_production: baseEnv,
      error_file: "./logs/pm2-error.log",
      out_file: "./logs/pm2-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
    },
  ],
};
