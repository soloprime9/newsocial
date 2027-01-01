import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { getSiteConfig } from "./siteConfig.js";
import { handleProfileRequest } from "./profileHandler.js";
import { handleTagRequest } from "./tagHandler.js";
import {
  cleanTopicSlug,
  slugifyPostTitle,
  resolvePostTopic,
  buildTopicPath,
  buildProfilePath,
  buildThreadPath,
  decodeShortId,
  splitHeadlineAndBody,
  buildConciseSeoTitle,
  buildSeoDescription,
  buildThreadJsonLd,
  buildWebsiteNode,
  buildCoreSitemapXml,
  buildDynamicSitemapXml,
} from "./schemaBuilders.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const FEED_CACHE_MS = 15 * 1000;
const SINGLE_CACHE_MS = 5 * 1000;
const SITEMAP_CACHE_MS = 60 * 1000;
const FEED_LIMIT = 25;

const _feedCache = new Map();
const _singleCache = new Map();
let _sitemapCache = { apiBase: "", ts: 0, xml: "" };

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function replaceMetaTag(html, regex, newValue) {
  const safeVal = escapeHtml(newValue);
  return html.replace(regex, (_m, prefix, suffix) => `${prefix}${safeVal}${suffix}`);
}

function getBrandCssVersion() {
  try {
    const cssPath = path.join(__dirname, "..", "assets", "brand.css");
    const raw = fs.readFileSync(cssPath);
    return crypto.createHash("sha1").update(raw).digest("hex").slice(0, 8);
  } catch {
    return "1";
  }
}

function formatBrandWordmark(name) {
  const clean = String(name || "FondPeace").trim();
  const m = clean.match(/^([A-Z][a-z]+)([A-Z].*)$/);
  if (m) return `<span>${escapeHtml(m[1])}<i>${escapeHtml(m[2])}</i></span>`;
  return `<span>${escapeHtml(clean)}</span>`;
}

function injectSiteConfig(html, site) {
  const cfg = JSON.stringify({
    siteName: site.siteName,
    siteOrigin: site.siteOrigin,
    apiBase: site.backendApiBase,
    defaultCover: site.defaultCover,
    siteLogo: site.siteLogo,
  }).replace(/<\/script/gi, "<\\/script");
  const cfgTag = `<script>window.__SITE_CONFIG__=${cfg};</script>`;
  const cssVer = getBrandCssVersion();
  const cssTag = `<link rel="stylesheet" href="/assets/brand.css?v=${cssVer}">`;
  const siteSignals = [
    `<meta name="application-name" content="${escapeHtml(site.siteName)}">`,
    `<link rel="icon" type="image/png" sizes="512x512" href="/assets/brand-logo-512.png">`,
    `<link rel="apple-touch-icon" sizes="512x512" href="/assets/brand-logo-512.png">`,
  ].join("\n");
  let out = html.replace(/https:\/\/www\.NewSocial\/assets\/[^\s"'<>]+/gi, `${site.siteOrigin}/assets/brand-logo.svg`);
  // Dynamically swap brand wordmark & visible brand name from SITE_NAME env (zero code edits when changing domain!)
  if (site.siteName && site.siteName !== "PulseHub") {
    out = out.replace(/<span>Pulse<i>Hub<\/i><\/span>/g, formatBrandWordmark(site.siteName));
    out = out.replace(/\bPulseHub\b/g, escapeHtml(site.siteName));
  }
  out = /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, (m) => `${m}\n${cfgTag}`) : `${cfgTag}\n${out}`;
  out = /<\/head>/i.test(out) ? out.replace(/<\/head>/i, `${siteSignals}\n${cssTag}\n</head>`) : `${out}\n${siteSignals}\n${cssTag}`;
  return out;
}

function matchesIfNoneMatch(req, etag) {
  const header = req && req.headers && req.headers["if-none-match"];
  if (!header || typeof header !== "string") return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  const cleanTarget = etag.replace(/^W\//i, "");
  return trimmed.split(",").some((c) => {
    const t = c.trim();
    return t === etag || t.replace(/^W\//i, "") === cleanTarget;
  });
}

function etagOf(body) {
  return `W/"${crypto.createHash("sha1").update(body).digest("base64url").slice(0, 18)}"`;
}

function sendCachedResponse(req, res, { statusCode = 200, contentType, body, browserMaxAge = 30, browserSwr = 120, cdnMaxAge = 180, cdnSwr = 600, tags = [], robotsTag = "" }) {
  const etag = etagOf(body);
  const headers = {
    "Content-Type": contentType,
    ETag: etag,
    "Cache-Control": `public, max-age=${browserMaxAge}, stale-while-revalidate=${browserSwr}`,
    "Vercel-CDN-Cache-Control": `public, max-age=${cdnMaxAge}, stale-while-revalidate=${cdnSwr}`,
  };
  if (tags.length) {
    headers["Vercel-Cache-Tag"] = tags
      .map((t) => (/^[\x21-\x7E]+$/.test(String(t)) ? String(t) : `t-${crypto.createHash("sha1").update(String(t)).digest("hex").slice(0, 10)}`))
      .join(", ");
  }
  if (robotsTag) headers["X-Robots-Tag"] = robotsTag;
  if (statusCode === 200 && matchesIfNoneMatch(req, etag)) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(statusCode, headers);
  return res.end(req.method === "HEAD" ? undefined : body);
}

function sendNoStoreResponse(res, statusCode, contentType, body, { robotsTag = "noindex, follow" } = {}) {
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Vercel-CDN-Cache-Control": "no-store",
  };
  if (robotsTag) headers["X-Robots-Tag"] = robotsTag;
  res.writeHead(statusCode, headers);
  return res.end(body);
}

function redirect301(res, location) {
  res.writeHead(301, { Location: location, "Cache-Control": "public, max-age=3600" });
  return res.end();
}

function firstExistingFile(paths) {
  for (const p of paths) {
    if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
  }
  return null;
}

function getConfiguredBackendBase() {
  return getSiteConfig().backendApiBase;
}

function safeMediaUrl(raw, apiBase) {
  if (!raw || typeof raw !== "string") return "";
  const s = raw.trim();
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith("/") && apiBase) return `${apiBase}${s}`;
  return "";
}

async function fetchWithRetry(url, { timeoutMs = 5000, retryTimeoutMs = 3000 } = {}) {
  let lastRes = null;
  for (const ms of [timeoutMs, retryTimeoutMs]) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
      if (res.status < 500) return res;
      lastRes = res;
    } catch (e) {
      if (ms === retryTimeoutMs) {
        if (lastRes) return lastRes;
        throw e;
      }
    }
  }
  return lastRes;
}

function normalizeServerPost(post, apiBase) {
  if (!post || !post._id) return null;
  const ts = Date.parse(post.createdAt);
  const createdMs = Number.isFinite(ts)
    ? ts
    : /^[a-f0-9]{24}$/i.test(String(post._id))
      ? parseInt(String(post._id).slice(0, 8), 16) * 1000
      : Date.now();
  const mediaUrl = safeMediaUrl(post.media || post.mediaUrl || (post.medias && post.medias.url) || "", apiBase);
  const mt = String(post.mediaType || "").toLowerCase();
  const isYt = /(youtube\.com|youtu\.be)/i.test(mediaUrl);
  const isVideo = Boolean(mediaUrl) && !isYt && (mt.startsWith("video") || /\.(mp4|mov|webm|mkv|m4v)(\?|#|$)/i.test(mediaUrl));
  const isPhoto = Boolean(mediaUrl) && !isVideo && !isYt && (mt.startsWith("image") || /\.(jpe?g|png|webp|gif|avif|bmp|svg|jfif)(\?|#|$)/i.test(mediaUrl));
  const kind = isVideo ? "video" : isPhoto ? "image" : "discussion";
  const tags = Array.isArray(post.tags)
    ? post.tags.map((t) => String(t || "").replace(/^#+/, "").trim()).filter(Boolean)
    : [];
  let width = Math.max(0, Math.round(Number(post.width) || 0));
  let height = Math.max(0, Math.round(Number(post.height) || 0));
  if ((!width || !height) && typeof post.resolution === "string") {
    const rm = post.resolution.match(/^(\d{2,5})\s*x\s*(\d{2,5})$/i);
    if (rm) { width = Number(rm[1]); height = Number(rm[2]); }
  }
  const rawTitle = String(post.title || "").trim();
  const topic = resolvePostTopic({ tags, category: post.category });
  return {
    id: String(post._id),
    slug: slugifyPostTitle(post.slug || rawTitle),
    topic,
    kind,
    category: String(post.category || "General").trim(),
    mediaUrl: isVideo || isPhoto ? mediaUrl : "",
    thumbUrl: safeMediaUrl(post.thumbnail || (isPhoto ? mediaUrl : ""), apiBase),
    title: rawTitle || (kind === "video" ? "Video Post" : kind === "image" ? "Photo Post" : "Discussion"),
    description: String(post.description || "").trim(),
    tags,
    location: String(post.location || "").trim(),
    duration: Math.max(0, Number(post.duration || 0)),
    width,
    height,
    views: Math.max(0, Number(post.views || 0)),
    likesCount: Array.isArray(post.likes) ? post.likes.length : Math.max(0, Number(post.likes || 0)),
    commentsCount: Array.isArray(post.comments) ? post.comments.length : Math.max(0, Number(post.commentCount || 0)),
    comments: Array.isArray(post.comments) ? post.comments : [],
    linkPreview: post.linkPreview || null,
    createdAt: post.createdAt || new Date(createdMs).toISOString(),
    updatedAt: post.updatedAt || post.createdAt || new Date(createdMs).toISOString(),
    createdMs,
    user: {
      id: String((post.userId && post.userId._id) || ""),
      username: String((post.userId && (post.userId.username || post.userId.name)) || "Member"),
      handle: String((post.userId && post.userId.username) || "").trim(),
      avatar: safeMediaUrl(post.userId && (post.userId.profilePicture || post.userId.profilePic || post.userId.avatar), apiBase),
      verified: Boolean(post.userId && (post.userId.isVerified || post.userId.isEmailVerified)),
    },
    raw: post,
  };
}

function compactPostForBootstrap(post) {
  if (!post || typeof post !== "object") return post;
  return {
    _id: post._id,
    slug: post.slug || "",
    category: post.category || "General",
    createdAt: post.createdAt,
    updatedAt: post.updatedAt,
    isPinned: Boolean(post.isPinned),
    media: post.media,
    mediaUrl: post.mediaUrl,
    mediaType: post.mediaType,
    thumbnail: post.thumbnail,
    title: post.title,
    description: post.description,
    tags: Array.isArray(post.tags) ? post.tags : undefined,
    location: post.location,
    duration: post.duration,
    width: post.width,
    height: post.height,
    resolution: post.resolution,
    views: Number(post.views || 0),
    likes: Array.isArray(post.likes) ? post.likes.map((x) => String((x && x._id) || x)).filter(Boolean) : Number(post.likes || 0),
    comments: Array.isArray(post.comments) ? post.comments : [],
    userId: post.userId && typeof post.userId === "object" ? {
      _id: post.userId._id,
      username: post.userId.username || "",
      name: post.userId.name || "",
      profilePicture: post.userId.profilePicture || "",
      profilePic: post.userId.profilePic || "",
      avatar: post.userId.avatar || "",
      isVerified: Boolean(post.userId.isVerified),
    } : undefined,
  };
}

async function fetchLiveFeed(site, page = 1, limit = FEED_LIMIT) {
  const key = `${site.backendApiBase}:p${page}:l${limit}`;
  const hit = _feedCache.get(key);
  if (hit && Date.now() - hit.ts < FEED_CACHE_MS) return hit.data;
  try {
    const res = await fetchWithRetry(`${site.backendApiBase}/social/feed?page=${page}&limit=${limit}&sort=latest&compact=1`);
    if (!res.ok) return { ok: false, posts: [], totalPosts: 0, totalPages: 1 };
    const data = await res.json();
    const posts = (Array.isArray(data?.posts) ? data.posts : [])
      .map((p) => normalizeServerPost(p, site.backendApiBase))
      .filter(Boolean);
    const totalPosts = Number(data?.totalPosts || posts.length);
    const totalPages = Math.max(1, Number(data?.totalPages || Math.ceil(totalPosts / limit) || 1));
    const result = { ok: true, posts, totalPosts, totalPages };
    if (_feedCache.size > 100) _feedCache.delete(_feedCache.keys().next().value);
    _feedCache.set(key, { ts: Date.now(), data: result });
    return result;
  } catch {
    return { ok: false, posts: [], totalPosts: 0, totalPages: 1 };
  }
}

async function fetchSingle(site, id) {
  if (!id || !/^[a-zA-Z0-9_-]{6,64}$/.test(id)) return { status: 404, post: null, related: [] };
  const key = `${site.backendApiBase}:${id}`;
  const hit = _singleCache.get(key);
  if (hit && Date.now() - hit.ts < SINGLE_CACHE_MS) return hit.data;
  try {
    const res = await fetchWithRetry(`${site.backendApiBase}/post/single/${encodeURIComponent(id)}?skipView=1`);
    if (res.status === 404) return { status: 404, post: null, related: [] };
    if (!res.ok) return { status: res.status, post: null, related: [] };
    const payload = await res.json();
    if (!payload?.post) return { status: 404, post: null, related: [] };
    const result = { status: 200, post: payload.post, related: Array.isArray(payload.related) ? payload.related : [] };
    if (_singleCache.size > 200) _singleCache.delete(_singleCache.keys().next().value);
    _singleCache.set(key, { ts: Date.now(), data: result });
    return result;
  } catch {
    return { status: 502, post: null, related: [] };
  }
}

async function fetchSitemapXml(site) {
  if (_sitemapCache.xml && _sitemapCache.apiBase === site.backendApiBase && Date.now() - _sitemapCache.ts < SITEMAP_CACHE_MS) {
    return _sitemapCache.xml;
  }
  try {
    const res = await fetchWithRetry(`${site.backendApiBase}/social/sitemap-data`);
    if (res.ok) {
      const xml = buildDynamicSitemapXml(await res.json(), site);
      _sitemapCache = { apiBase: site.backendApiBase, ts: Date.now(), xml };
      return xml;
    }
  } catch {}
  return _sitemapCache.xml || buildDynamicSitemapXml({ posts: [], tags: [], profiles: [] }, site);
}

function renderInlineHashtagsHtml(text, seenTagsSet) {
  const safe = String(text || "");
  const parts = safe.split(/(#[\p{L}\p{M}\p{N}_]+)/gu);
  return parts.map((part) => {
    if (!part) return "";
    if (part.startsWith("#") && part.length > 1) {
      const clean = part.slice(1);
      const slug = cleanTopicSlug(clean);
      if (slug) {
        if (seenTagsSet) seenTagsSet.add(slug);
        return `<a class="inline-tag" href="${buildTopicPath(slug)}">${escapeHtml(part)}</a>`;
      }
    }
    return escapeHtml(part);
  }).join("");
}

function buildSsrFeedCards(posts, page, totalPages) {
  if (!posts.length) {
    return `<div class="empty-box" style="text-align:center;padding:38px 20px;background:var(--card);border:1px solid var(--line);border-radius:18px"><h2 style="margin-bottom:8px">No posts yet</h2><p style="color:var(--mute);margin-bottom:16px">Publish the first photo, video, or discussion on your new community.</p><a class="btn" href="/upload" style="display:inline-flex;padding:10px 18px;border-radius:999px;background:var(--blue);color:#fff;font-weight:700">+ Upload Post</a></div>`;
  }
  const cards = posts.map((p, idx) => {
    const href = buildThreadPath(p.id, p.topic, p.slug, p.user.handle);
    const { headline, body } = splitHeadlineAndBody(p.title, p.description, p.kind);
    const creatorHtml = p.user.handle
      ? `<a class="username" href="${buildProfilePath(p.user.handle)}">${escapeHtml(p.user.username)}</a>`
      : `<span class="username">${escapeHtml(p.user.username)}</span>`;
    const mediaHtml = p.kind === "video" && p.mediaUrl
      ? `<div class="stage is-video"><video controls muted playsinline preload="metadata"${p.thumbUrl ? ` poster="${escapeHtml(p.thumbUrl)}"` : ""}><source src="${escapeHtml(p.mediaUrl)}" type="video/mp4"></video></div>`
      : p.kind === "image" && p.mediaUrl
        ? `<div class="stage is-photo"><a href="${href}"><img src="${escapeHtml(p.mediaUrl)}" alt="${escapeHtml(headline)}"${idx === 0 ? ' fetchpriority="high"' : ' loading="lazy"'}></a></div>`
        : "";
    const shownBody = body ? (body.length > 220 ? `${body.slice(0, 220)}…` : body) : "";
    return `<article class="card" id="post-${escapeHtml(p.id)}" data-post-id="${escapeHtml(p.id)}">
  <div class="card-head">
    <div class="avatar-fallback">${escapeHtml((p.user.username || "M").slice(0, 1).toUpperCase())}</div>
    <div class="creator">
      <div class="creator-row">${creatorHtml}</div>
      <div class="subline"><time datetime="${escapeHtml(p.createdAt)}">${escapeHtml(p.createdAt.slice(0, 10))}</time>${p.location ? ` · ${escapeHtml(p.location)}` : ""}</div>
    </div>
    <div class="more-menu-wrap"><button type="button" class="more-dots-btn" aria-label="Post options"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button></div>
  </div>
  ${mediaHtml}
  <div class="caption-box"><h2 class="caption-title"><a href="${href}">${escapeHtml(headline)}</a></h2>${shownBody ? `<p>${renderInlineHashtagsHtml(shownBody)}</p>` : ""}</div>
</article>`;
  }).join("\n");

  const pag = totalPages > 1
    ? `<nav style="display:flex;justify-content:center;gap:12px;margin:20px 0">${page > 1 ? `<a class="pill-btn" href="${page === 2 ? "/" : `/?page=${page - 1}`}" rel="prev">← Previous</a>` : ""}<span>Page ${page} of ${totalPages}</span>${page < totalPages ? `<a class="pill-btn" href="/?page=${page + 1}" rel="next">Next →</a>` : ""}</nav>`
    : "";
  return `<div class="stream">${cards}</div>${pag}`;
}

function buildSsrCommentsHtml(comments, depth = 0) {
  if (!Array.isArray(comments) || !comments.length) return "";
  return comments.map((c) => {
    const text = String(c?.CommentText || c?.replyText || c?.text || "").trim();
    if (!text) return "";
    const u = c.userId && typeof c.userId === "object" ? c.userId : {};
    const uname = String(u.username || u.name || "Member").trim();
    const handle = String(u.username || "").trim();
    const dateStr = c.createdAt && Number.isFinite(Date.parse(c.createdAt)) ? new Date(c.createdAt).toISOString() : "";
    const likes = Array.isArray(c.likes) ? c.likes.length : Number(c.likes || 0);
    const userEl = handle
      ? `<a class="comment-user" href="${buildProfilePath(handle)}">${escapeHtml(uname)}</a>`
      : `<span class="comment-user">${escapeHtml(uname)}</span>`;
    const replies = depth < 3 ? buildSsrCommentsHtml(c.replies, depth + 1) : "";
    return `<div class="comment-item${depth > 0 ? " comment-reply" : ""}"${c._id ? ` id="c-${escapeHtml(String(c._id))}"` : ""}>
  <div class="comment-rail"><div class="comment-av">${escapeHtml(uname.slice(0, 1).toUpperCase())}</div>${replies ? '<span class="comment-thread-line" aria-hidden="true"></span>' : ""}</div>
  <div class="comment-body">
    <div class="comment-meta">${userEl}${dateStr ? ` · <time datetime="${escapeHtml(dateStr)}">${escapeHtml(dateStr.slice(0, 10))}</time>` : ""}${likes > 0 ? ` · ♥ ${likes}` : ""}</div>
    <div class="comment-text">${escapeHtml(text)}</div>
    ${replies ? `<div class="comment-replies">${replies}</div>` : ""}
  </div>
</div>`;
  }).filter(Boolean).join("\n");
}

function buildSinglePostSsrHtml(p) {
  const { headline, body } = splitHeadlineAndBody(p.title, p.description, p.kind);
  const dim = p.width > 0 && p.height > 0 ? ` width="${p.width}" height="${p.height}"` : "";
  const mediaHtml = p.kind === "video" && p.mediaUrl
    ? `<div class="stage is-video"><video controls playsinline preload="metadata"${p.thumbUrl ? ` poster="${escapeHtml(p.thumbUrl)}"` : ""}${dim}><source src="${escapeHtml(p.mediaUrl)}" type="video/mp4"></video></div>`
    : p.kind === "image" && p.mediaUrl
      ? `<div class="stage is-photo"><img src="${escapeHtml(p.mediaUrl)}" alt="${escapeHtml(headline)}"${dim}></div>`
      : "";
  const inlineTags = new Set();
  const bodyHtml = body ? renderInlineHashtagsHtml(body, inlineTags) : "";
  const headHtml = renderInlineHashtagsHtml(headline, inlineTags);
  const extraTags = (p.tags || []).filter((t) => {
    const slug = cleanTopicSlug(t);
    return slug && !inlineTags.has(slug);
  });
  const tagsHtml = extraTags.map((t) => `<a class="tag-pill" href="${buildTopicPath(t)}">#${escapeHtml(t)}</a>`).join("");
  const profileHref = p.user.handle ? buildProfilePath(p.user.handle) : "";
  const avNode = `<div class="avatar-fallback">${escapeHtml((p.user.username || "M").slice(0, 1).toUpperCase())}</div>`;
  const commentsHtml = buildSsrCommentsHtml(p.comments);

  return `<article class="post-card" data-post-id="${escapeHtml(p.id)}">
  <div class="card-head">
    ${profileHref ? `<a class="avatar-link" href="${profileHref}">${avNode}</a>` : avNode}
    <div class="creator">
      <div class="creator-row">${profileHref ? `<a class="username" href="${profileHref}">${escapeHtml(p.user.username)}</a>` : `<span class="username">${escapeHtml(p.user.username)}</span>`}</div>
      <div class="subline"><time datetime="${escapeHtml(p.createdAt)}">${escapeHtml(p.createdAt.slice(0, 10))}</time>${p.location ? ` · <span>${escapeHtml(p.location)}</span>` : ""}</div>
    </div>
    <div class="more-menu-wrap"><button type="button" class="more-dots-btn" aria-label="Post options"><svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg></button></div>
  </div>
  ${mediaHtml}
  <div class="post-body">
    <h1 class="post-h1">${headHtml}</h1>
    ${bodyHtml ? `<p class="post-desc">${bodyHtml}</p>` : ""}
    ${tagsHtml ? `<div class="tags-row">${tagsHtml}</div>` : ""}
    <div class="interact-bar"><div class="interact-left"><span>♥ ${p.likesCount}</span><span>💬 ${p.commentsCount}</span><span class="views-stat">👁 ${p.views} views</span></div></div>
    <section class="comments-wrap" aria-label="Comments">
      <h2 class="comments-heading">Discussion (${p.commentsCount})</h2>
      <div class="comment-list">${commentsHtml || '<p class="comment-empty">No comments yet. Start the conversation!</p>'}</div>
    </section>
  </div>
</article>`;
}

function buildRelatedSsrHtml(relatedList, apiBase, excludeId) {
  const items = (relatedList || [])
    .map((r) => normalizeServerPost(r, apiBase))
    .filter((r) => r && r.id !== excludeId)
    .slice(0, 8);
  if (!items.length) {
    return {
      html: `<div class="related-head"><h2>Related Posts</h2><span>More from the community</span></div><div class="empty-box" style="padding:26px 20px;text-align:center"><p style="color:var(--mute);margin-bottom:12px">More related posts will appear here as the community grows.</p><a class="pill-btn is-primary" href="/upload">+ Share a Post</a></div>`,
      items: [],
    };
  }
  const cards = items.map((r) => {
    const { headline } = splitHeadlineAndBody(r.title, r.description, r.kind);
    const href = buildThreadPath(r.id, r.topic, r.slug, r.user.handle);
    const thumb = r.thumbUrl
      ? `<img src="${escapeHtml(r.thumbUrl)}" alt="${escapeHtml(headline)}" loading="lazy">`
      : r.kind === "video" && r.mediaUrl
        ? `<video src="${escapeHtml(r.mediaUrl)}" muted playsinline preload="metadata"></video>`
        : `<div class="rel-text-thumb">${escapeHtml(headline.slice(0, 56))}</div>`;
    return `<a class="rel-card" href="${href}">
  <div class="rel-media">${thumb}<span class="rel-badge">${r.kind === "video" ? "Video" : r.kind === "image" ? "Photo" : "Discussion"}</span></div>
  <div class="rel-body"><div class="rel-title">${escapeHtml(headline)}</div><div class="rel-stats"><span>♥ ${r.likesCount}</span><span>💬 ${r.commentsCount}</span><span>👁 ${r.views}</span></div></div>
</a>`;
  }).join("\n");
  return {
    html: `<div class="related-head"><h2>Related Posts</h2><span>More in the community</span></div><div class="related-grid">${cards}</div>`,
    items,
  };
}

function renderNotFoundHtml(site, title = "Not Found") {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)} | ${escapeHtml(site.siteName)}</title><meta name="robots" content="noindex, follow"><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#080a0c;color:#f1f5f4;padding:24px}.b{max-width:440px;background:#111519;border:1px solid rgba(255,255,255,.1);border-radius:18px;padding:30px;text-align:center}a{display:inline-block;margin-top:14px;padding:9px 18px;border-radius:999px;background:linear-gradient(135deg,#10b981,#0ea5e9);color:#fff;font-weight:700;text-decoration:none}</style></head><body><main class="b"><h1>${escapeHtml(title)}</h1><p>This page could not be found.</p><a href="/">Back to Home</a></main></body></html>`;
}

export async function handleRequest(req, res) {
  const site = getSiteConfig();
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = reqUrl.pathname || "/";

  // Redirect legacy /post.html or /feed.html cleanly
  if (pathname === "/feed.html" || pathname === "/feed/") return redirect301(res, "/");
  if (pathname === "/post.html" || pathname === "/post/") return redirect301(res, "/");
  if (pathname === "/upload.html") return redirect301(res, "/upload");
  if (pathname === "/login.html") return redirect301(res, "/login");
  if (pathname === "/signup.html") return redirect301(res, "/signup");

  const STATIC_POLICY_REDIRECTS = {
    "/about.html": "/about",
    "/about/": "/about",
    "/aboutus": "/about",
    "/contact.html": "/contact",
    "/contact/": "/contact",
    "/contactus": "/contact",
    "/privacy.html": "/privacy",
    "/privacy/": "/privacy",
    "/privacypolicy": "/privacy",
    "/privacy-policy": "/privacy",
    "/terms.html": "/terms",
    "/terms/": "/terms",
    "/termcondition": "/terms",
    "/terms-of-service": "/terms",
    "/guidelines.html": "/guidelines",
    "/guidelines/": "/guidelines",
    "/community-guidelines": "/guidelines",
  };
  const policyTarget = STATIC_POLICY_REDIRECTS[pathname.toLowerCase()];
  if (policyTarget) return redirect301(res, policyTarget);

  if (pathname === "/about" || pathname === "/contact" || pathname === "/privacy" || pathname === "/terms" || pathname === "/guidelines") {
    const file = path.join(__dirname, "..", `${pathname.slice(1)}.html`);
    if (!fs.existsSync(file)) return sendNoStoreResponse(res, 404, "text/html; charset=utf-8", renderNotFoundHtml(site));
    let html = fs.readFileSync(file, "utf-8")
      .replace(/\{\{SITE_NAME\}\}/g, escapeHtml(site.siteName))
      .replace(/\{\{SITE_ORIGIN\}\}/g, escapeHtml(site.siteOrigin))
      .replace(/\{\{CONTACT_EMAIL\}\}/g, escapeHtml(site.contactEmail))
      .replace(/\{\{DEFAULT_COVER\}\}/g, escapeHtml(site.defaultCover))
      .replace(/\{\{SITE_LOGO\}\}/g, escapeHtml(site.siteLogo));
    html = injectSiteConfig(html, site);
    return sendCachedResponse(req, res, {
      contentType: "text/html; charset=utf-8",
      body: html,
      browserMaxAge: 300,
      browserSwr: 600,
      cdnMaxAge: 3600,
      cdnSwr: 86400,
      tags: ["policy", pathname.slice(1)],
    });
  }
  if (pathname === "/health") {
    return sendNoStoreResponse(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true, site: site.siteName, apiBase: site.backendApiBase }), { robotsTag: "noindex" });
  }

  if (pathname === "/robots.txt") {
    const body = `User-agent: *\nAllow: /\n\nSitemap: ${site.siteOrigin}/sitemap.xml\n`;
    return sendCachedResponse(req, res, { contentType: "text/plain; charset=utf-8", body, browserMaxAge: 3600, cdnMaxAge: 86400, tags: ["static"] });
  }

  if (pathname === "/sitemap.xml") {
    // Lean FalconSpido-style sitemap: homepage + core pages + upload/login/signup (posts, tags & profiles are discovered via SSR links on /)
    const xml = buildCoreSitemapXml(site);
    return sendCachedResponse(req, res, { contentType: "application/xml; charset=utf-8", body: xml, browserMaxAge: 3600, cdnMaxAge: 86400, tags: ["static", "sitemap"] });
  }

  // Static assets (/assets/*, /favicon.ico)
    if (pathname === "/favicon.ico") {
      const f = firstExistingFile([path.join(__dirname, "..", "assets", "brand-logo.svg")]);
      if (f) {
        res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=604800" });
        return res.end(fs.readFileSync(f));
      }
    }
  if (pathname.startsWith("/assets/")) {
    const clean = path.posix.normalize(pathname);
    if (!clean.includes("..")) {
      const full = path.join(__dirname, "..", clean.slice(1));
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        const ext = path.extname(full).toLowerCase();
        const buf = fs.readFileSync(full);
        const etag = etagOf(buf);
        const reqV = reqUrl.searchParams.get("v");
        const isCurrentCss = clean === "/assets/brand.css" && reqV && reqV === getBrandCssVersion();
        const cacheHdr = isCurrentCss
          ? "public, max-age=31536000, immutable"
          : ext === ".css" || ext === ".js"
            ? "public, max-age=60, must-revalidate"
            : "public, max-age=86400";
        const headers = { "Content-Type": MIME[ext] || "application/octet-stream", ETag: etag, "Cache-Control": cacheHdr };
        if (matchesIfNoneMatch(req, etag)) { res.writeHead(304, headers); return res.end(); }
        res.writeHead(200, headers);
        return res.end(req.method === "HEAD" ? undefined : buf);
      }
    }
    return sendNoStoreResponse(res, 404, "text/plain; charset=utf-8", "404 Not Found");
  }

  // Safe R2 upload proxy for localhost & CORS fallback (strictly restricted to *.r2.cloudflarestorage.com presigned URLs)
  if (pathname === "/api/r2-proxy") {
    if (req.method !== "PUT") {
      return sendNoStoreResponse(res, 405, "application/json; charset=utf-8", JSON.stringify({ error: "Method not allowed" }));
    }
    const signedUrl = String(req.headers["x-r2-signed-url"] || "").trim();
    let parsedTarget;
    try { parsedTarget = new URL(signedUrl); } catch {
      return sendNoStoreResponse(res, 400, "application/json; charset=utf-8", JSON.stringify({ error: "Invalid signed URL" }));
    }
    if (
      parsedTarget.protocol !== "https:" ||
      !parsedTarget.hostname.endsWith(".r2.cloudflarestorage.com") ||
      !parsedTarget.searchParams.has("X-Amz-Signature")
    ) {
      return sendNoStoreResponse(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: "Forbidden target URL" }));
    }
    try {
      const maxBytes = 26 * 1024 * 1024;
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > maxBytes) {
          return sendNoStoreResponse(res, 413, "application/json; charset=utf-8", JSON.stringify({ error: "Payload too large" }));
        }
        chunks.push(chunk);
      }
      const r2Res = await fetch(signedUrl, {
        method: "PUT",
        headers: { "Content-Type": req.headers["content-type"] || "application/octet-stream" },
        body: Buffer.concat(chunks),
        signal: AbortSignal.timeout(60000),
      });
      if (!r2Res.ok) {
        const errText = await r2Res.text().catch(() => "");
        return sendNoStoreResponse(res, r2Res.status, "application/json; charset=utf-8", JSON.stringify({ error: `R2 upload failed (${r2Res.status})`, details: errText.slice(0, 200) }));
      }
      return sendNoStoreResponse(res, 200, "application/json; charset=utf-8", JSON.stringify({ ok: true }));
    } catch (proxyErr) {
      return sendNoStoreResponse(res, 502, "application/json; charset=utf-8", JSON.stringify({ error: proxyErr?.message || "R2 proxy upload failed" }));
    }
  }

  // Same-origin API proxies for feed.html & post.html
  if (pathname === "/api/feed") {
    const page = Math.max(1, parseInt(reqUrl.searchParams.get("page") || "1", 10) || 1);
    const feed = await fetchLiveFeed(site, page, FEED_LIMIT);
    return sendCachedResponse(req, res, {
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({
        success: feed.ok,
        mode: feed.ok ? "live" : "error",
        totalPosts: feed.totalPosts,
        totalPages: feed.totalPages,
        posts: feed.posts.map((p) => compactPostForBootstrap(p.raw)),
      }),
      browserMaxAge: 15, cdnMaxAge: 60, robotsTag: "noindex",
    });
  }
  if (pathname === "/api/post") {
    const id = (reqUrl.searchParams.get("id") || "").trim();
    const result = await fetchSingle(site, id);
    return sendNoStoreResponse(res, result.status, "application/json; charset=utf-8", JSON.stringify({ success: result.status === 200, post: result.post, related: result.related }), { robotsTag: "noindex" });
  }

  // Clean 301s from legacy paths -> canonical /user/<username>, /tag/<slug>, /p/<code>/<slug>
  if (pathname === "/feed") {
    const tag = reqUrl.searchParams.get("tag");
    return redirect301(res, tag ? buildTopicPath(tag) : "/");
  }
  // Legacy /post/<id> and /t/<topic>/comments/<id>/<slug> -> canonical /p/<shortId>/<slug>
  if (pathname.startsWith("/post/") || pathname.match(/^\/t\/[^/]+\/comments\//i)) {
    const segs = pathname.split("/").filter(Boolean);
    const rawId = pathname.startsWith("/post/") ? (segs[1] || "") : (segs[3] || "");
    const id = decodeShortId(rawId);
    const fetched = await fetchSingle(site, id);
    if (fetched.status === 200 && fetched.post) {
      const n = normalizeServerPost(fetched.post, site.backendApiBase);
      if (n) return redirect301(res, buildThreadPath(n.id, n.topic, n.slug));
    }
    return sendNoStoreResponse(res, 404, "text/html; charset=utf-8", renderNotFoundHtml(site, "Post Not Found"));
  }
  // Legacy /t/<slug> and /tags/<slug> -> canonical /tag/<slug>
  if (pathname.startsWith("/t/") || pathname.startsWith("/tags/")) {
    const raw = pathname.startsWith("/tags/") ? pathname.slice(6) : pathname.slice(3);
    const slug = cleanTopicSlug(raw.replace(/\/+$/, ""));
    return redirect301(res, slug ? buildTopicPath(slug) : "/");
  }
  // Legacy /profile/<username> and /u/<username> -> canonical /user/<username>
  if (pathname.startsWith("/profile/") || pathname.startsWith("/u/")) {
    const raw = pathname.startsWith("/profile/") ? pathname.slice(9) : pathname.slice(3);
    const handle = decodeURIComponent(raw.replace(/\/+$/, "")).trim().replace(/^@+/, "");
    return redirect301(res, handle ? buildProfilePath(handle) : "/");
  }
  // /@<username> -> canonical profile /user/<username>
  const handleOnlyMatch = pathname.match(/^\/@([^/]+)\/?$/i);
  if (handleOnlyMatch) {
    return redirect301(res, buildProfilePath(decodeURIComponent(handleOnlyMatch[1])));
  }

  // Core pages: /upload, /login, /signup (clean URLs indexable like FalconSpido; ?redirect= variants kept out of GSC canonical duplicates)
  if (pathname === "/upload" || pathname === "/login" || pathname === "/signup") {
    const file = path.join(__dirname, "..", `${pathname.slice(1)}.html`);
    if (!fs.existsSync(file)) return sendNoStoreResponse(res, 404, "text/html; charset=utf-8", renderNotFoundHtml(site));
    let html = fs.readFileSync(file, "utf-8")
      .replace(/http:\/\/localhost:3001/g, site.siteOrigin)
      .replace(/(<meta property="og:image" content=")\/assets\/brand-logo\.svg(")/i, `$1${escapeHtml(site.siteLogo)}$2`);
    const isRedirectVariant = (pathname === "/login" || pathname === "/signup") && reqUrl.searchParams.has("redirect");
    if (isRedirectVariant) {
      html = html
        .replace(/<meta\s+name="robots"[^>]*>/i, '<meta name="robots" content="noindex, nofollow">')
        .replace(/<link\s+rel="canonical"[^>]*>\s*/i, "");
      html = injectSiteConfig(html, site);
      return sendNoStoreResponse(res, 200, "text/html; charset=utf-8", html, { robotsTag: "noindex, nofollow" });
    }
    html = injectSiteConfig(html, site);
    return sendNoStoreResponse(res, 200, "text/html; charset=utf-8", html, { robotsTag: "" });
  }

  // Homepage / -> Unified Community Feed (feed.html)
  if (pathname === "/" || pathname === "/index.html") {
    const feedFile = path.join(__dirname, "..", "feed.html");
    const page = Math.max(1, parseInt(reqUrl.searchParams.get("page") || "1", 10) || 1);
    const feed = await fetchLiveFeed(site, page, FEED_LIMIT);
    let html = fs.readFileSync(feedFile, "utf-8");
    const canonical = page > 1 ? `${site.siteOrigin}/?page=${page}` : `${site.siteOrigin}/`;
    const homeTitle = page > 1
      ? `${site.siteName} — Page ${page} | Videos, Photos & Discussions`
      : `${site.siteName} — Videos, Photos & Community Discussions`;
    const homeDesc = `Explore the latest videos, photos, and community discussions on ${site.siteName}. Newest posts appear first.`;
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(homeTitle)}</title>`);
    html = replaceMetaTag(html, /(<meta name="description"[^>]*content=")[^"]*(")/i, homeDesc);
    html = replaceMetaTag(html, /(<link rel="canonical"[^>]*href=")[^"]*(")/i, canonical);
    html = replaceMetaTag(html, /(<meta property="og:site_name"[^>]*content=")[^"]*(")/i, site.siteName);
    html = replaceMetaTag(html, /(<meta property="og:url"[^>]*content=")[^"]*(")/i, canonical);
    html = replaceMetaTag(html, /(<meta property="og:title"[^>]*content=")[^"]*(")/i, homeTitle);
    html = replaceMetaTag(html, /(<meta property="og:description"[^>]*content=")[^"]*(")/i, homeDesc);
    html = replaceMetaTag(html, /(<meta property="og:image"[^>]*content=")[^"]*(")/i, site.defaultCover);
    html = replaceMetaTag(html, /(<meta property="og:image:alt"[^>]*content=")[^"]*(")/i, `${site.siteName} — Community Feed`);
    html = replaceMetaTag(html, /(<meta name="twitter:title"[^>]*content=")[^"]*(")/i, homeTitle);
    html = replaceMetaTag(html, /(<meta name="twitter:description"[^>]*content=")[^"]*(")/i, homeDesc);
    html = replaceMetaTag(html, /(<meta name="twitter:image"[^>]*content=")[^"]*(")/i, site.defaultCover);
    html = html.replace(
      /<script type="application\/ld\+json" id="feedSchemaJsonLd">[\s\S]*?<\/script>/i,
      `<script type="application/ld+json" id="feedSchemaJsonLd">\n${JSON.stringify({ "@context": "https://schema.org", "@graph": [buildWebsiteNode(site), { "@type": "CollectionPage", "@id": `${canonical}#webpage`, url: canonical, name: homeTitle, description: homeDesc, isPartOf: { "@id": `${site.siteOrigin}/#website` } }] })}\n</script>`
    );
    const statusLabel = feed.posts.length ? `${feed.totalPosts} ${feed.totalPosts === 1 ? "post" : "posts"} · Latest first` : "Ready for your first post";
    html = html.replace(/<span id="statusText">[\s\S]*?<\/span>/i, `<span id="statusText">${statusLabel}</span>`);
    html = html.replace('<div id="feedContainer" aria-live="polite"></div>', `<div id="feedContainer" aria-live="polite">${buildSsrFeedCards(feed.posts, page, feed.totalPages)}</div>`);
    const boot = JSON.stringify(feed.posts.map((p) => compactPostForBootstrap(p.raw))).replace(/<\/script/gi, "<\\/script");
    html = html.replace("<!-- __SSR_BOOTSTRAP__ -->", `<script>window.__INITIAL_FEED_POSTS__=${boot};</script>`);
    html = injectSiteConfig(html, site);
    return sendCachedResponse(req, res, { contentType: "text/html; charset=utf-8", body: html, tags: ["home"] });
  }

  // Reddit-style comment permalink (both /@user/p/<code>/.../c/<cid> and /p/<code>/.../c/<cid>)
  const cmtMatchUser = pathname.match(/^\/@([^/]+)\/p\/([^/]+)(?:\/([^/]+))?\/c\/([^/]+)\/?$/i);
  const cmtMatchPlain = !cmtMatchUser ? pathname.match(/^\/p\/([^/]+)(?:\/([^/]+))?\/c\/([^/]+)\/?$/i) : null;
  if (cmtMatchUser || cmtMatchPlain) {
    const rawId = decodeURIComponent(cmtMatchUser ? cmtMatchUser[2] : cmtMatchPlain[1]);
    const cid = decodeURIComponent(cmtMatchUser ? cmtMatchUser[4] : cmtMatchPlain[3]);
    const fetched = await fetchSingle(site, decodeShortId(rawId));
    if (fetched.status === 200 && fetched.post) {
      const n = normalizeServerPost(fetched.post, site.backendApiBase);
      if (n) return redirect301(res, `${buildThreadPath(n.id, n.topic, n.slug, n.user.handle)}#c-${encodeURIComponent(cid)}`);
    }
    return sendNoStoreResponse(res, 404, "text/html; charset=utf-8", renderNotFoundHtml(site, "Comment Not Found"));
  }

  // Canonical unified post route: /p/<16char-shortId>/<4-word-slug>
  // Legacy /@<username>/p/<code>/<slug>, /p/<hexId>, and wrong slugs 301 redirect here.
  const userPostMatch = pathname.match(/^\/@([^/]+)\/p\/([^/]+)(?:\/([^/]+))?\/?$/i);
  const plainPostMatch = !userPostMatch ? pathname.match(/^\/p\/([^/]+)(?:\/([^/]+))?\/?$/i) : null;
  if (userPostMatch || plainPostMatch) {
    const rawCode = decodeURIComponent(userPostMatch ? userPostMatch[2] : plainPostMatch[1]);
    const id = decodeShortId(rawCode);

    const fetched = await fetchSingle(site, id);
    if (fetched.status === 404 || !fetched.post) {
      return sendNoStoreResponse(res, fetched.status >= 500 ? 503 : 404, "text/html; charset=utf-8", renderNotFoundHtml(site, fetched.status >= 500 ? "Backend Unavailable" : "Post Not Found"));
    }
    const norm = normalizeServerPost(fetched.post, site.backendApiBase);
    if (!norm) return sendNoStoreResponse(res, 404, "text/html; charset=utf-8", renderNotFoundHtml(site, "Post Not Found"));

    const canonicalPath = buildThreadPath(norm.id, norm.topic, norm.slug, norm.user.handle);
    if (pathname !== canonicalPath) {
      return redirect301(res, canonicalPath);
    }

    let html = fs.readFileSync(path.join(__dirname, "..", "post.html"), "utf-8");
    const { headline, body } = splitHeadlineAndBody(norm.title, norm.description, norm.kind);
    const pageUrl = `${site.siteOrigin}${canonicalPath}`;
    const titleTag = buildConciseSeoTitle(headline, site.siteName);
    const desc = buildSeoDescription(headline, body, norm.user.username, norm.topic, site.siteName);
    const thumb = norm.thumbUrl || (norm.kind === "image" ? norm.mediaUrl : site.defaultCover);
    const kw = norm.tags.length ? norm.tags.join(", ") : norm.topic;

    html = html.replace(/<title id="metaTitle">[\s\S]*?<\/title>/i, `<title id="metaTitle">${escapeHtml(titleTag)}</title>`);
    html = replaceMetaTag(html, /(<meta name="description" id="metaDesc" content=")[^"]*(")/i, desc);
    html = replaceMetaTag(html, /(<meta name="keywords" id="metaKeywords" content=")[^"]*(")/i, kw);
    html = replaceMetaTag(html, /(<link rel="canonical" id="canonicalLink" href=")[^"]*(")/i, pageUrl);
    html = replaceMetaTag(html, /(<meta property="og:site_name"[^>]*content=")[^"]*(")/i, site.siteName);
    html = replaceMetaTag(html, /(<meta property="og:type" id="ogTypeMeta" content=")[^"]*(")/i, norm.kind === "video" ? "video.other" : "article");
    html = replaceMetaTag(html, /(<meta property="og:url" id="ogUrlMeta" content=")[^"]*(")/i, pageUrl);
    html = replaceMetaTag(html, /(<meta property="og:title" id="ogTitleMeta" content=")[^"]*(")/i, titleTag);
    html = replaceMetaTag(html, /(<meta property="og:description" id="ogDescMeta" content=")[^"]*(")/i, desc);
    html = replaceMetaTag(html, /(<meta property="og:image" id="ogImageMeta" content=")[^"]*(")/i, thumb);
    html = replaceMetaTag(html, /(<meta property="og:image:alt" id="ogImageAltMeta" content=")[^"]*(")/i, headline);
    html = replaceMetaTag(html, /(<meta name="twitter:title" id="twTitleMeta" content=")[^"]*(")/i, titleTag);
    html = replaceMetaTag(html, /(<meta name="twitter:description" id="twDescMeta" content=")[^"]*(")/i, desc);
    html = replaceMetaTag(html, /(<meta name="twitter:image" id="twImageMeta" content=")[^"]*(")/i, thumb);
    if (norm.kind === "video" && norm.mediaUrl) {
      html = replaceMetaTag(html, /(<meta property="og:video" id="ogVideoMeta" content=")[^"]*(")/i, norm.mediaUrl);
      html = replaceMetaTag(html, /(<meta property="og:video:type" id="ogVideoTypeMeta" content=")[^"]*(")/i, "video/mp4");
      html = replaceMetaTag(html, /(<meta name="twitter:card" id="twCardMeta" content=")[^"]*(")/i, "player");
      html = replaceMetaTag(html, /(<meta name="twitter:player" id="twPlayerMeta" content=")[^"]*(")/i, norm.mediaUrl);
    }

    const rel = buildRelatedSsrHtml(fetched.related, site.backendApiBase, norm.id);
    const jsonLd = buildThreadJsonLd(norm, rel.items, site).replace(/<\/script/gi, "<\\/script");
    html = html.replace(
      /<script type="application\/ld\+json" id="postSchemaJsonLd">[\s\S]*?<\/script>/i,
      `<script type="application/ld+json" id="postSchemaJsonLd">\n${jsonLd}\n</script>`
    );
    html = html.replace(/<a href="\/" id="crumbTopicLink">[\s\S]*?<\/a>/i, `<a href="${buildTopicPath(norm.topic)}" id="crumbTopicLink">#${escapeHtml(norm.topic)}</a>`);
    html = html.replace(/<span id="crumbCurrent">[\s\S]*?<\/span>/i, `<span id="crumbCurrent">${escapeHtml(headline)}</span>`);
    html = html.replace('<div id="postContainer" aria-live="polite"></div>', `<div id="postContainer" aria-live="polite">${buildSinglePostSsrHtml(norm)}</div>`);
    if (rel.html) {
      html = html.replace('<aside class="related-shell" id="relatedAside" aria-label="Related Posts"></aside>', `<aside class="related-shell" id="relatedAside" aria-label="Related Posts">${rel.html}</aside>`);
    }
    const postBoot = JSON.stringify(fetched.post).replace(/<\/script/gi, "<\\/script");
    const relBoot = JSON.stringify((fetched.related || []).slice(0, 8)).replace(/<\/script/gi, "<\\/script");
    html = html.replace("<!-- __SSR_POST_BOOTSTRAP__ -->", `<script>window.__INITIAL_SINGLE_POST__=${postBoot};window.__INITIAL_RELATED_POSTS__=${relBoot};</script>`);
    html = injectSiteConfig(html, site);
    return sendCachedResponse(req, res, {
      contentType: "text/html; charset=utf-8",
      body: html,
      browserMaxAge: 0,
      browserSwr: 30,
      cdnMaxAge: 15,
      cdnSwr: 60,
      tags: [`post-${norm.id}`, "post-single"],
    });
  }

  // Wrap sendCachedResponse so /tag/<slug> and /user/<username> also receive __SITE_CONFIG__ + brand.css
  const sendCachedWithSkin = (rq, rs, opts) => {
    const body = opts && typeof opts.body === "string" && String(opts.contentType || "").includes("text/html")
      ? injectSiteConfig(opts.body, site)
      : opts.body;
    return sendCachedResponse(rq, rs, { ...opts, body });
  };

  // Topic Hub /tag/<slug>
  if (await handleTagRequest(req, res, reqUrl, pathname, {
    fetchWithRetry, normalizeServerPost, getConfiguredBackendBase, firstExistingFile, escapeHtml, replaceMetaTag, sendCachedResponse: sendCachedWithSkin, sendNoStoreResponse, SITE_ORIGIN: site.siteOrigin, SITE_NAME: site.siteName, DEFAULT_COVER: site.defaultCover,
  })) return;

  // Profile /user/<username>
  if (await handleProfileRequest(req, res, reqUrl, pathname, {
    fetchWithRetry, normalizeServerPost, getConfiguredBackendBase, safeMediaUrl, firstExistingFile, escapeHtml, replaceMetaTag, sendCachedResponse: sendCachedWithSkin, sendNoStoreResponse, SITE_ORIGIN: site.siteOrigin, SITE_NAME: site.siteName, DEFAULT_COVER: site.defaultCover,
  })) return;

  return sendNoStoreResponse(res, 404, "text/html; charset=utf-8", renderNotFoundHtml(site));
}

export function startServer(port) {
  const site = getSiteConfig();
  const listenPort = Number(port || site.port || 3001);
  const server = http.createServer(handleRequest);
  server.listen(listenPort, () => {
    console.log(`🚀 ${site.siteName} running at http://localhost:${listenPort} -> API ${site.backendApiBase}`);
  });
  return server;
}
