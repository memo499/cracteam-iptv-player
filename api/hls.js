const UPSTREAM_HOST = "92.113.151.217";
const ALLOWED_PREFIXES = ["/salla-freetv/", "/test3/"];

function isAllowed(target) {
  return target.hostname === UPSTREAM_HOST && ALLOWED_PREFIXES.some((prefix) => target.pathname.startsWith(prefix));
}

function proxiedUrl(target) {
  return `/api/hls?url=${encodeURIComponent(target.toString())}`;
}

function rewritePlaylist(body, baseUrl) {
  return body
    .split(/\r?\n/)
    .map((line) => {
      const rewrittenAttributes = line.replace(/URI="([^"]+)"/g, (_, uri) => {
        const absolute = new URL(uri, baseUrl);
        return `URI="${proxiedUrl(absolute)}"`;
      });
      if (!rewrittenAttributes || rewrittenAttributes.startsWith("#") || !rewrittenAttributes.trim()) {
        return rewrittenAttributes;
      }
      try {
        return proxiedUrl(new URL(rewrittenAttributes.trim(), baseUrl));
      } catch {
        return rewrittenAttributes;
      }
    })
    .join("\n");
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Origin, Accept, Content-Type");
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const raw = Array.isArray(req.query.url) ? req.query.url[0] : req.query.url;
  if (!raw) return res.status(400).json({ error: "Missing url" });

  let target;
  try {
    target = new URL(raw);
  } catch {
    return res.status(400).json({ error: "Invalid url" });
  }
  if (target.protocol !== "http:" || !isAllowed(target)) {
    return res.status(403).json({ error: "Upstream not allowed" });
  }

  try {
    const upstream = await fetch(target, {
      headers: {
        Accept: req.headers.accept || "*/*",
        ...(req.headers.range ? { Range: req.headers.range } : {}),
      },
    });
    const contentType = upstream.headers.get("content-type") || "";
    const looksLikePlaylist = target.pathname.endsWith(".m3u8") || contentType.includes("mpegurl") || contentType.includes("m3u");
    const buffer = Buffer.from(await upstream.arrayBuffer());

    if (looksLikePlaylist) {
      const playlist = rewritePlaylist(buffer.toString("utf8"), target.toString());
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
      return res.status(upstream.status).send(playlist);
    }

    if (contentType) res.setHeader("Content-Type", contentType);
    const contentLength = upstream.headers.get("content-length");
    if (contentLength) res.setHeader("Content-Length", contentLength);
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) res.setHeader("Content-Range", contentRange);
    return res.status(upstream.status).send(buffer);
  } catch (error) {
    return res.status(502).json({ error: "Upstream unavailable", detail: String(error?.message || error) });
  }
};
