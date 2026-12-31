import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadDotEnv() {
  const envPath = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      const key = m[1];
      if (process.env[key] !== undefined && process.env[key] !== "") continue;
      let val = m[2].trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  } catch {}
}

loadDotEnv();

export function getSiteConfig() {
  const isVercel = process.env.VERCEL === "1" || Boolean(process.env.VERCEL);
  const siteName = (process.env.SITE_NAME || "FondPeace").trim();
  const defaultOrigin = isVercel ? "https://newsocial-five.vercel.app" : "http://localhost:3001";
  const defaultBackend = isVercel ? "https://newsocialbackend-pied.vercel.app" : "http://localhost:4001";
  const siteOrigin = (process.env.SITE_ORIGIN || defaultOrigin).trim().replace(/\/+$/, "");
  const backendApiBase = (process.env.BACKEND_API_BASE || defaultBackend).trim().replace(/\/+$/, "");
  const defaultCover = (process.env.DEFAULT_COVER_URL || `${siteOrigin}/assets/brand-og-cover.png`).trim();
  const siteLogo = (process.env.SITE_LOGO_URL || `${siteOrigin}/assets/brand-logo-512.png`).trim();
  const logoWidth = Number(process.env.SITE_LOGO_WIDTH || 512);
  const logoHeight = Number(process.env.SITE_LOGO_HEIGHT || 512);
  let contactEmail = (process.env.CONTACT_EMAIL || "").trim();
  if (!contactEmail) {
    try {
      const host = new URL(siteOrigin).hostname.replace(/^www\./i, "");
      contactEmail = host && host !== "localhost" && host !== "127.0.0.1" && !host.endsWith(".vercel.app") ? `support@${host}` : "support@fondpeace.com";
    } catch {
      contactEmail = "support@fondpeace.com";
    }
  }
  const port = Number(process.env.PORT || 3001);

  return {
    siteName,
    siteOrigin,
    backendApiBase,
    defaultCover,
    siteLogo,
    logoWidth,
    logoHeight,
    contactEmail,
    port,
  };
}
