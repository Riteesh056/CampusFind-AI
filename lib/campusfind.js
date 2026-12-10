const crypto = require('crypto');

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const MAX_BASE64_IMAGE_CHARS = 2_500_000;
const MAX_PHOTO_CACHE_SIZE = 500;

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'near', 'found', 'lost', 'item', 'items',
  'my', 'was', 'were', 'from', 'this', 'that', 'have', 'has', 'had',
  'into', 'onto', 'over', 'under', 'around', 'about', 'very', 'some',
  'room', 'floor', 'building', 'campus', 'area', 'left', 'missing',
]);

const photoCompareCache = new Map();

function setCachedPhoto(key, value) {
  if (photoCompareCache.has(key)) {
    photoCompareCache.delete(key);
  } else if (photoCompareCache.size >= MAX_PHOTO_CACHE_SIZE) {
    const oldestKey = photoCompareCache.keys().next().value;
    photoCompareCache.delete(oldestKey);
  }
  photoCompareCache.set(key, value);
}

function clampString(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const data = match[2];
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) return null;
  if (data.length > MAX_BASE64_IMAGE_CHARS) return null;
  return { mimeType, data };
}

function tokenize(text) {
  if (typeof text !== 'string') return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function basicMatch(lostItem, foundItem) {
  let score = 0;
  const reasons = [];

  const lostCat = clampString(lostItem.category, 120).toLowerCase();
  const foundCat = clampString(foundItem.category, 120).toLowerCase();
  if (lostCat && foundCat && lostCat === foundCat) {
    score += 35;
    reasons.push('Same item category');
  }

  const lostDescTokens = [...new Set(tokenize(lostItem.description))];
  const foundDescSet = new Set(tokenize(foundItem.description));
  const descMatches = lostDescTokens.filter((t) => foundDescSet.has(t));
  if (descMatches.length > 0) {
    const denom = Math.max(2, Math.min(lostDescTokens.length, 4));
    const ratio = Math.min(1, descMatches.length / denom);
    score += Math.round(ratio * 40);
    reasons.push('Matching keywords in item description');
  }

  const lostLoc = clampString(lostItem.location, 200).toLowerCase();
  const foundLoc = clampString(foundItem.location, 200).toLowerCase();
  const lostLocTokens = [...new Set(tokenize(lostLoc))];
  const foundLocSet = new Set(tokenize(foundLoc));
  const locMatches = lostLocTokens.filter((t) => foundLocSet.has(t));
  if (
    locMatches.length > 0 ||
    (lostLoc && foundLoc && (foundLoc.includes(lostLoc) || lostLoc.includes(foundLoc)))
  ) {
    const locDenom = Math.max(1, Math.min(lostLocTokens.length, 2));
    const locRatio = locMatches.length > 0 ? Math.min(1, locMatches.length / locDenom) : 1;
    score += Math.round(locRatio * 20);
    reasons.push('Reported in a similar campus area');
  }

  const lostMs = Date.parse(lostItem.dateTime || '');
  const foundMs = Date.parse(foundItem.dateTime || '');
  if (!Number.isNaN(lostMs) && !Number.isNaN(foundMs)) {
    const diffHours = (foundMs - lostMs) / (1000 * 60 * 60);
    if (diffHours >= -2 && diffHours <= 24 * 7) {
      score += 5;
      reasons.push('Reported within a plausible timeframe');
    }
  }

  if (reasons.length === 0) {
    reasons.push('Limited overlap across category, location, and keywords');
  }

  return {
    foundId: foundItem.id,
    score: Math.max(0, Math.min(95, Math.round(score))),
    reasons: reasons.slice(0, 3),
    isBasicFallback: true,
  };
}

function hashPhotoPair(lostDataUrl, foundDataUrl) {
  return crypto
    .createHash('sha256')
    .update(lostDataUrl)
    .update('|')
    .update(foundDataUrl)
    .digest('hex');
}

function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();

  function middleware(req, res, next) {
    const now = Date.now();
    if (hits.size > 1000) {
      for (const [key, entry] of hits.entries()) {
        if (entry.resetAt <= now) hits.delete(key);
      }
    }

    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    if (entry.count > max) {
      return res.status(429).json({ ok: false, error: 'RATE_LIMITED', message });
    }
    return next();
  }

  middleware.reset = () => hits.clear();
  return middleware;
}

module.exports = {
  clampString,
  parseDataUrl,
  tokenize,
  basicMatch,
  hashPhotoPair,
  photoCompareCache,
  setCachedPhoto,
  createRateLimiter,
};
