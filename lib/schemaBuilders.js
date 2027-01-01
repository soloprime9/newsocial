const SLUG_RE = /^[\p{L}\p{M}\p{N}_-]{1,64}$/u;

export function cleanTopicSlug(raw) {
  if (raw === null || raw === undefined) return "";
  let s = String(raw).trim().replace(/^#+/, "").replace(/^t\//i, "").trim();
  if (!s) return "";
  s = s.replace(/\s+/g, "-").replace(/[^a-zA-Z0-9\p{L}\p{M}\p{N}_-]/gu, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  s = s.toLowerCase();
  if (!s || s.length > 64 || !SLUG_RE.test(s)) return "";
  return s;
}

export function encodeShortId(id) {
  const s = String(id || "").trim();
  if (/^[a-f0-9]{24}$/i.test(s)) {
    return Buffer.from(s, "hex").toString("base64url");
  }
  return s;
}

export function decodeShortId(code) {
  const s = String(code || "").trim();
  if (/^[a-f0-9]{24}$/i.test(s)) return s.toLowerCase();
  if (/^[A-Za-z0-9_-]{16}$/.test(s)) {
    try {
      const hex = Buffer.from(s, "base64url").toString("hex");
      if (/^[a-f0-9]{24}$/.test(hex)) return hex;
    } catch {}
  }
  return s;
}

export function slugifyPostTitle(raw) {
  const words = String(raw || "")
    .replace(/#[\p{L}\p{M}\p{N}_]+/gu, "")
    .replace(/https?:\/\/\S+/gi, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .filter(Boolean)
    .slice(0, 5);
  let out = "";
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > 42 && out) break;
    out = next;
  }
  return out;
}

export function resolvePostTopic(p) {
  if (p && Array.isArray(p.tags) && p.tags.length > 0) {
    const slug = cleanTopicSlug(p.tags[0]);
    if (slug) return slug;
  }
  if (p && p.category) {
    const slug = cleanTopicSlug(p.category);
    if (slug) return slug;
  }
  return "general";
}

export function buildTopicPath(topicSlug) {
  const s = cleanTopicSlug(topicSlug) || "general";
  return `/t/${encodeURIComponent(s)}/`;
}

export function buildProfilePath(username) {
  const u = String(username || "").trim();
  return u ? `/u/${encodeURIComponent(u)}/` : "/";
}

/**
 * Short, clean, creator-branded unified post URL:
 *   /@<username>/p/<16-char-shortId>/<4-word-slug>
 * Falls back to /p/<shortId>/<slug> if handle is empty.
 */
export function buildThreadPath(id, _topic = "general", slug = "", handle = "") {
  const shortId = encodeShortId(id);
  const cleanSlug = slugifyPostTitle(slug);
  const cleanHandle = String(handle || "").trim().replace(/^@+/, "");
  const base = cleanHandle ? `/@${encodeURIComponent(cleanHandle)}/p/${encodeURIComponent(shortId)}` : `/p/${encodeURIComponent(shortId)}`;
  return cleanSlug ? `${base}/${encodeURIComponent(cleanSlug)}` : base;
}

export function splitHeadlineAndBody(rawTitle, rawDesc, kind = "discussion") {
  const t = String(rawTitle || "").replace(/\r\n/g, "\n").trim();
  const d = String(rawDesc || "").replace(/\r\n/g, "\n").trim();

  let headline = "";
  let body = "";

  if (d) {
    headline = t.replace(/\s+/g, " ").trim();
    body = d;
  } else if (t.includes("\n")) {
    const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
    headline = lines[0] || "";
    body = lines.slice(1).join("\n").trim();
  } else {
    headline = t;
    body = "";
  }

  const cleanHead = headline.replace(/(?:\s+#[\p{L}\p{M}\p{N}_]+)+\s*$/u, "").trim();
  if (cleanHead.length >= 6) headline = cleanHead;

  if (headline.length > 96) {
    const original = headline;
    let cut = headline.slice(0, 90).trim();
    const sp = cut.lastIndexOf(" ");
    if (sp >= 36) cut = cut.slice(0, sp);
    headline = `${cut.replace(/[\s\-–—|:.,;!?]+$/g, "")}…`;
    if (!body) body = original;
  }

  if (!headline) {
    headline = kind === "video" ? "Video Post" : kind === "image" ? "Photo Post" : "Community Discussion";
  }

  return {
    headline,
    body,
    fullText: body || (d ? d : t) || headline,
  };
}

export function buildConciseSeoTitle(headline, siteName) {
  const brand = String(siteName || "PulseHub").trim();
  const suffix = ` | ${brand}`;
  const maxHead = Math.max(20, 60 - suffix.length);
  const clean = String(headline || "").replace(/\s+/g, " ").trim();
  let base = clean;
  if (clean.length > maxHead) {
    let cut = clean.slice(0, maxHead - 1).trim();
    const sp = cut.lastIndexOf(" ");
    if (sp >= 18) cut = cut.slice(0, sp);
    base = `${cut.replace(/[\s\-–—|:.,;!?]+$/g, "")}…`;
  }
  return `${base}${suffix}`;
}

export function buildSeoDescription(headline, body, authorName, topic, siteName) {
  const src = String(body || headline || "").replace(/\s+/g, " ").trim();
  if (!src) {
    return `Discussion in t/${topic} by u/${authorName} on ${siteName}.`;
  }
  if (src.length <= 158) return src;
  let cut = src.slice(0, 155).trim();
  const sp = cut.lastIndexOf(" ");
  if (sp >= 80) cut = cut.slice(0, sp);
  return `${cut.replace(/[\s\-–—|:.,;!?]+$/g, "")}…`;
}

export function formatIsoDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return undefined;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}${r || (!h && !m) ? `${r}S` : ""}`;
}

function toIsoDate(raw, fallback) {
  const ms = Date.parse(raw);
  if (Number.isFinite(ms)) return new Date(ms).toISOString();
  return fallback || new Date().toISOString();
}

function buildAuthorNode(userObj, siteOrigin, fallbackName = "Member") {
  const u = userObj && typeof userObj === "object" ? userObj : {};
  const name = String(u.username || u.name || fallbackName).trim() || fallbackName;
  const handle = String(u.username || "").trim();
  const node = { "@type": "Person", name };
  if (u._id) node.identifier = String(u._id);
  if (handle) node.url = `${siteOrigin}${buildProfilePath(handle)}`;
  return node;
}

function buildSchemaComments(comments, pageUrl, siteOrigin) {
  if (!Array.isArray(comments) || comments.length === 0) return [];
  const out = [];
  for (let i = 0; i < comments.length; i++) {
    const c = comments[i];
    if (!c || typeof c !== "object") continue;
    const text = String(c.CommentText || c.replyText || c.text || "").trim();
    if (!text) continue;
    const pubIso = toIsoDate(c.createdAt);
    const modIso = c.updatedAt ? toIsoDate(c.updatedAt, pubIso) : pubIso;
    const likesCount = Array.isArray(c.likes) ? c.likes.length : Math.max(0, Number(c.likes || 0));
    const replies = buildSchemaComments(c.replies, pageUrl, siteOrigin);

    const node = {
      "@type": "Comment",
      author: buildAuthorNode(c.userId, siteOrigin, c.username || "Member"),
      datePublished: pubIso,
      dateCreated: pubIso,
      dateModified: modIso,
      text,
      position: out.length + 1,
    };
    if (c._id) {
      node.identifier = String(c._id);
      node.url = `${pageUrl}#c-${encodeURIComponent(String(c._id))}`;
    }
    if (likesCount > 0) node.upvoteCount = likesCount;
    if (replies.length > 0) {
      node.commentCount = replies.length;
      node.comment = replies;
    }
    out.push(node);
  }
  return out;
}

export function buildWebsiteNode(site) {
  let hostName = "";
  try { hostName = new URL(site.siteOrigin).hostname.replace(/^www\./i, ""); } catch {}
  const isLocal = !hostName || hostName === "localhost" || hostName === "127.0.0.1";
  const node = {
    "@type": "WebSite",
    "@id": `${site.siteOrigin}/#website`,
    name: site.siteName,
    url: `${site.siteOrigin}/`,
  };
  if (!isLocal && hostName.toLowerCase() !== site.siteName.toLowerCase()) {
    node.alternateName = hostName;
  }
  return node;
}

export function buildThreadJsonLd(p, relatedPosts, site) {
  const topic = p.topic || resolvePostTopic(p);
  const topicUrl = `${site.siteOrigin}${buildTopicPath(topic)}`;
  const pageUrl = `${site.siteOrigin}${buildThreadPath(p.id, topic, p.slug, p.user && p.user.handle)}`;
  const { headline, body, fullText } = splitHeadlineAndBody(p.title, p.description, p.kind);
  const desc = buildSeoDescription(headline, body, p.user.username, topic, site.siteName);
  const keywords =
    Array.isArray(p.tags) && p.tags.length > 0
      ? p.tags.join(", ")
      : headline.split(/\s+/).filter(Boolean).slice(0, 8).join(", ");
  const pubIso = toIsoDate(p.createdAt);
  const modIso = toIsoDate(p.updatedAt || p.createdAt, pubIso);
  const thumb = p.thumbUrl || (p.kind === "image" ? p.mediaUrl : site.defaultCover) || site.defaultCover;

  const publisher = {
    "@type": "Organization",
    name: site.siteName,
    url: site.siteOrigin,
    logo: {
      "@type": "ImageObject",
      url: site.siteLogo,
      width: site.logoWidth,
      height: site.logoHeight,
    },
  };

  const authorObj = { "@type": "Person", name: p.user.username };
  if (p.user.id) authorObj.identifier = String(p.user.id);
  if (p.user.handle) authorObj.url = `${site.siteOrigin}${buildProfilePath(p.user.handle)}`;

  const interactionStatistic = [
    {
      "@type": "InteractionCounter",
      interactionType: { "@type": "LikeAction" },
      userInteractionCount: Number(p.likesCount || 0),
    },
    {
      "@type": "InteractionCounter",
      interactionType: { "@type": "CommentAction" },
      userInteractionCount: Number(p.commentsCount || 0),
    },
    {
      "@type": "InteractionCounter",
      interactionType: { "@type": p.kind === "video" ? "WatchAction" : "ViewAction" },
      userInteractionCount: Number(p.views || 0),
    },
  ];

  const graph = [
    buildWebsiteNode(site),
    {
      "@type": "BreadcrumbList",
      "@id": `${pageUrl}#breadcrumb`,
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Home", item: `${site.siteOrigin}/` },
        { "@type": "ListItem", position: 2, name: `#${topic}`, item: topicUrl },
        { "@type": "ListItem", position: 3, name: headline, item: pageUrl },
      ],
    },
  ];

  let mediaRef = null;
  if (p.kind === "video" && p.mediaUrl) {
    const videoNode = {
      "@type": "VideoObject",
      "@id": `${pageUrl}#video`,
      url: pageUrl,
      name: headline,
      description: desc,
      thumbnailUrl: [thumb],
      contentUrl: p.mediaUrl,
      uploadDate: pubIso,
      datePublished: pubIso,
      dateModified: modIso,
      encodingFormat: "video/mp4",
      publisher,
      author: authorObj,
      interactionStatistic,
      keywords,
      isFamilyFriendly: true,
      potentialAction: { "@type": "WatchAction", target: pageUrl },
      mainEntityOfPage: { "@type": "WebPage", "@id": pageUrl },
    };
    const isoDur = formatIsoDuration(p.duration);
    if (isoDur) videoNode.duration = isoDur;
    if (p.width > 0 && p.height > 0) {
      videoNode.width = p.width;
      videoNode.height = p.height;
    }
    graph.push(videoNode);
    mediaRef = { kind: "video", id: `${pageUrl}#video`, thumb };
  } else if (p.kind === "image" && p.mediaUrl) {
    const imageNode = {
      "@type": "ImageObject",
      "@id": `${pageUrl}#image`,
      url: pageUrl,
      name: headline,
      caption: headline,
      description: desc,
      contentUrl: p.mediaUrl,
      thumbnailUrl: thumb,
      datePublished: pubIso,
      dateModified: modIso,
      publisher,
      author: authorObj,
      interactionStatistic,
      keywords,
      isFamilyFriendly: true,
      potentialAction: { "@type": "ViewAction", target: pageUrl },
      mainEntityOfPage: { "@type": "WebPage", "@id": pageUrl },
    };
    if (p.width > 0 && p.height > 0) {
      imageNode.width = p.width;
      imageNode.height = p.height;
    }
    graph.push(imageNode);
    mediaRef = { kind: "image", id: `${pageUrl}#image`, thumb };
  }

  const schemaComments = buildSchemaComments(p.comments, pageUrl, site.siteOrigin);
  const relatedLinks = (Array.isArray(relatedPosts) ? relatedPosts : [])
    .filter((r) => r && r.id && r.id !== p.id)
    .slice(0, 8)
    .map((r) => `${site.siteOrigin}${buildThreadPath(r.id, r.topic || resolvePostTopic(r), r.slug, r.user && r.user.handle)}`);

  const discussionNode = {
    "@type": "DiscussionForumPosting",
    "@id": `${pageUrl}#post`,
    url: pageUrl,
    identifier: String(p.id),
    headline,
    articleBody: fullText,
    text: fullText,
    datePublished: pubIso,
    dateModified: modIso,
    author: authorObj,
    publisher,
    isPartOf: {
      "@type": "WebPage",
      name: `#${topic}`,
      url: topicUrl,
    },
    keywords,
    interactionStatistic,
    mainEntityOfPage: { "@type": "WebPage", "@id": pageUrl },
  };

  if (mediaRef && mediaRef.kind === "video") {
    discussionNode.video = { "@id": mediaRef.id };
    discussionNode.image = mediaRef.thumb;
  } else if (mediaRef && mediaRef.kind === "image") {
    discussionNode.image = { "@id": mediaRef.id };
  } else if (p.linkPreview && p.linkPreview.image) {
    discussionNode.image = p.linkPreview.image;
  } else {
    discussionNode.image = site.defaultCover;
  }

  if (relatedLinks.length > 0) discussionNode.relatedLink = relatedLinks;
  if (schemaComments.length > 0) {
    discussionNode.commentCount = schemaComments.length;
    discussionNode.comment = schemaComments;
  }

  graph.push(discussionNode);
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph });
}

export function buildTopicJsonLd(topic, posts, pageUrl, site) {
  const items = (posts || []).slice(0, 20).map((p, i) => ({
    "@type": "ListItem",
    position: i + 1,
    url: `${site.siteOrigin}${buildThreadPath(p.id, p.topic || topic, p.slug, p.user && p.user.handle)}`,
    name: splitHeadlineAndBody(p.title, p.description, p.kind).headline,
  }));
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      buildWebsiteNode(site),
      {
        "@type": "BreadcrumbList",
        "@id": `${pageUrl}#breadcrumb`,
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: `${site.siteOrigin}/` },
          { "@type": "ListItem", position: 2, name: `t/${topic}`, item: pageUrl },
        ],
      },
      {
        "@type": "CollectionPage",
        "@id": `${pageUrl}#webpage`,
        url: pageUrl,
        name: `t/${topic} — ${site.siteName}`,
        isPartOf: { "@id": `${site.siteOrigin}/#website` },
        mainEntity: { "@type": "ItemList", numberOfItems: items.length, itemListElement: items },
      },
    ],
  });
}

export function buildProfileJsonLd(user, postsCount, pageUrl, site) {
  const person = {
    "@type": "Person",
    name: user.name || user.username,
    alternateName: user.username,
    url: pageUrl,
  };
  if (user.bio) person.description = user.bio;
  if (user.avatar) person.image = user.avatar;
  if (user.sameAs && user.sameAs.length) person.sameAs = user.sameAs;
  person.interactionStatistic = [
    {
      "@type": "InteractionCounter",
      interactionType: { "@type": "WriteAction" },
      userInteractionCount: Number(postsCount || 0),
    },
  ];
  return JSON.stringify({
    "@context": "https://schema.org",
    "@graph": [
      buildWebsiteNode(site),
      {
        "@type": "ProfilePage",
        "@id": `${pageUrl}#profile`,
        url: pageUrl,
        mainEntity: person,
      },
    ],
  });
}

function escapeXml(str) {
  return String(str || "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildCoreSitemapXml(site) {
  const origin = site.siteOrigin;
  const nowIso = new Date().toISOString().slice(0, 10);
  const entries = [
    { path: "/", changefreq: "hourly", priority: "1.0" },
    { path: "/about", changefreq: "monthly", priority: "0.6" },
    { path: "/contact", changefreq: "monthly", priority: "0.6" },
    { path: "/guidelines", changefreq: "monthly", priority: "0.6" },
    { path: "/terms", changefreq: "monthly", priority: "0.6" },
    { path: "/privacy", changefreq: "monthly", priority: "0.6" },
    { path: "/upload", changefreq: "monthly", priority: "0.5" },
    { path: "/login", changefreq: "monthly", priority: "0.5" },
    { path: "/signup", changefreq: "monthly", priority: "0.5" },
  ];
  const urls = entries.map((e) => `  <url>
    <loc>${escapeXml(`${origin}${e.path}`)}</loc>
    <lastmod>${nowIso}</lastmod>
    <changefreq>${e.changefreq}</changefreq>
    <priority>${e.priority}</priority>
  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>`;
}

export function buildDynamicSitemapXml(sitemapData, site) {
  const origin = site.siteOrigin;
  const nowIso = new Date().toISOString().slice(0, 10);
  const urls = [
    `  <url>
    <loc>${escapeXml(`${origin}/`)}</loc>
    <lastmod>${nowIso}</lastmod>
    <changefreq>hourly</changefreq>
    <priority>1.0</priority>
  </url>`,
    ...["/about", "/contact", "/guidelines", "/terms", "/privacy"].map((p) => `  <url>
    <loc>${escapeXml(`${origin}${p}`)}</loc>
    <lastmod>${nowIso}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.5</priority>
  </url>`),
  ];

  const posts = Array.isArray(sitemapData?.posts) ? sitemapData.posts : [];
  for (const p of posts) {
    if (!p || !p.id) continue;
    const topic = cleanTopicSlug(p.topic) || "general";
    const loc = `${origin}${buildThreadPath(p.id, topic, p.slug || p.title, p.username || "")}`;
    const lastmod = p.updatedAt ? toIsoDate(p.updatedAt).slice(0, 10) : nowIso;
    const mt = String(p.mediaType || "").toLowerCase();
    const isVideo = mt.startsWith("video") || /\.(mp4|mov|webm|mkv|m4v)(\?|$)/i.test(p.media || "");
    const isImage = !isVideo && (mt.startsWith("image") || /\.(jpe?g|png|webp|gif|avif|jfif)(\?|$)/i.test(p.media || ""));

    let mediaXml = "";
    if (isVideo && /^https?:\/\//i.test(p.media || "")) {
      const thumb = /^https?:\/\//i.test(p.thumbnail || "") ? p.thumbnail : site.defaultCover;
      const dur = p.duration >= 1 && p.duration <= 28800 ? `\n      <video:duration>${Math.round(p.duration)}</video:duration>` : "";
      mediaXml = `\n    <video:video>
      <video:thumbnail_loc>${escapeXml(thumb)}</video:thumbnail_loc>
      <video:title>${escapeXml((p.title || "Video").slice(0, 100))}</video:title>
      <video:description>${escapeXml((p.description || p.title || `Watch on ${site.siteName}`).slice(0, 2000))}</video:description>
      <video:content_loc>${escapeXml(p.media)}</video:content_loc>
      <video:publication_date>${escapeXml(toIsoDate(p.createdAt))}</video:publication_date>${dur}
    </video:video>`;
    } else if (isImage && /^https?:\/\//i.test(p.media || "")) {
      mediaXml = `\n    <image:image>
      <image:loc>${escapeXml(p.media)}</image:loc>
    </image:image>`;
    }

    urls.push(`  <url>
    <loc>${escapeXml(loc)}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>${mediaXml}
  </url>`);
  }

  const tags = Array.isArray(sitemapData?.tags) ? sitemapData.tags : [];
  for (const t of tags) {
    const slug = cleanTopicSlug(t && t.slug);
    if (!slug) continue;
    urls.push(`  <url>
    <loc>${escapeXml(`${origin}${buildTopicPath(slug)}`)}</loc>
    <lastmod>${t.lastmod ? toIsoDate(t.lastmod).slice(0, 10) : nowIso}</lastmod>
    <changefreq>daily</changefreq>
    <priority>0.7</priority>
  </url>`);
  }

  const profiles = Array.isArray(sitemapData?.profiles) ? sitemapData.profiles : [];
  for (const u of profiles) {
    const handle = String((u && u.username) || "").trim();
    if (!handle) continue;
    urls.push(`  <url>
    <loc>${escapeXml(`${origin}${buildProfilePath(handle)}`)}</loc>
    <lastmod>${u.lastmod ? toIsoDate(u.lastmod).slice(0, 10) : nowIso}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.6</priority>
  </url>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls.join("\n")}
</urlset>
`;
}
