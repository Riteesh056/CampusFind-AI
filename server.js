require('dotenv').config();
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { GoogleGenAI, Type } = require('@google/genai');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';

app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'near', 'found', 'lost', 'item', 'items',
  'my', 'was', 'were', 'from', 'this', 'that', 'have', 'has', 'had',
  'into', 'onto', 'over', 'under', 'around', 'about', 'very', 'some',
  'room', 'floor', 'building', 'campus', 'area', 'left', 'missing',
]);

function getGeminiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({ apiKey });
}

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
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

  const lostCat = (lostItem.category || '').trim().toLowerCase();
  const foundCat = (foundItem.category || '').trim().toLowerCase();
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

  const lostLoc = (lostItem.location || '').trim().toLowerCase();
  const foundLoc = (foundItem.location || '').trim().toLowerCase();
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

const PHOTO_COMPARE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    comparisons: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          foundId: { type: Type.STRING },
          photoScore: { type: Type.INTEGER },
          visualVerdict: {
            type: Type.STRING,
            enum: ['STRONG', 'POSSIBLE', 'DIFFERENT'],
          },
        },
        required: ['foundId', 'photoScore', 'visualVerdict'],
      },
    },
  },
  required: ['comparisons'],
};

const VISUAL_REASONS = {
  STRONG: 'Photos show a matching item appearance',
  POSSIBLE: 'Photos show some visual similarity',
  DIFFERENT: 'Photos show visual differences',
};

const photoCompareCache = new Map();

function hashPhotoPair(lostDataUrl, foundDataUrl) {
  return crypto
    .createHash('sha256')
    .update(lostDataUrl)
    .update('|')
    .update(foundDataUrl)
    .digest('hex');
}

async function comparePhotosWithGemini(ai, lostImg, foundCandidates) {
  const parts = [
    {
      text: [
        'Compare the LOST ITEM PHOTO against each confidential FOUND CANDIDATE PHOTO.',
        'Judge ONLY whether the photos show the same physical item based on object type, shape, color, and visible features.',
        'Return JSON `{ "comparisons": [ { "foundId": string, "photoScore": integer (0-100), "visualVerdict": "STRONG" | "POSSIBLE" | "DIFFERENT" } ] }` for every candidate.',
        'Clearly different objects or colors must score under 30 with visualVerdict="DIFFERENT".',
        '',
        'LOST ITEM PHOTO:',
      ].join('\n'),
    },
    { inlineData: lostImg },
  ];

  foundCandidates.forEach((candidate) => {
    parts.push({ text: `FOUND CANDIDATE PHOTO [foundId="${candidate.id}"]:` });
    parts.push({ inlineData: candidate.foundImg });
  });

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: [{ role: 'user', parts }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: PHOTO_COMPARE_SCHEMA,
      temperature: 0.1,
    },
  });

  const parsed = JSON.parse(response.text);
  if (!parsed || !Array.isArray(parsed.comparisons)) {
    throw new Error('Invalid photo comparison array from Gemini');
  }

  const validIds = new Set(foundCandidates.map((c) => c.id));
  const resultMap = new Map();

  parsed.comparisons.forEach((entry) => {
    if (!entry || typeof entry.foundId !== 'string' || !validIds.has(entry.foundId)) return;
    if (resultMap.has(entry.foundId)) return;
    const rawScore = Number(entry.photoScore);
    if (Number.isNaN(rawScore)) return;
    const photoScore = Math.max(0, Math.min(100, Math.round(rawScore)));
    const visualVerdict =
      entry.visualVerdict === 'STRONG' || entry.visualVerdict === 'POSSIBLE' || entry.visualVerdict === 'DIFFERENT'
        ? entry.visualVerdict
        : photoScore >= 70
          ? 'STRONG'
          : photoScore >= 45
            ? 'POSSIBLE'
            : 'DIFFERENT';

    resultMap.set(entry.foundId, { photoScore, visualVerdict });
  });

  return resultMap;
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    hasGeminiKey: Boolean((process.env.GEMINI_API_KEY || '').trim()),
    model: GEMINI_MODEL,
  });
});

app.post('/api/match', async (req, res) => {
  const { lostItem, foundItems } = req.body || {};

  if (!lostItem || !Array.isArray(foundItems)) {
    return res.status(400).json({ error: 'lostItem and foundItems array are required.' });
  }

  if (lostItem.returned) {
    return res.json({ usedFallback: false, matches: [], photoUpdates: [] });
  }

  const activeFound = foundItems.filter((item) => item && item.id && !item.returned);
  if (activeFound.length === 0) {
    return res.json({ usedFallback: false, matches: [], photoUpdates: [] });
  }

  const lostImg = parseDataUrl(lostItem.imageDataUrl);
  const ai = getGeminiClient();
  const photoResultsByFoundId = new Map();
  const uncachedForGemini = [];
  const photoUpdates = [];
  let usedFallback = false;

  activeFound.forEach((item) => {
    if (
      item.cachedPhoto &&
      typeof item.cachedPhoto.photoScore === 'number' &&
      typeof item.cachedPhoto.visualVerdict === 'string'
    ) {
      photoResultsByFoundId.set(item.id, item.cachedPhoto);
      return;
    }

    const foundImg = parseDataUrl(item.imageDataUrl);
    if (!lostImg || !foundImg) {
      usedFallback = true;
      return;
    }

    const serverHash = hashPhotoPair(lostItem.imageDataUrl, item.imageDataUrl);
    const cached = photoCompareCache.get(serverHash);
    if (cached) {
      photoResultsByFoundId.set(item.id, cached);
      photoUpdates.push({
        foundId: item.id,
        pairKey: item.pairKey || null,
        photoScore: cached.photoScore,
        visualVerdict: cached.visualVerdict,
      });
      return;
    }

    uncachedForGemini.push({
      id: item.id,
      pairKey: item.pairKey || null,
      serverHash,
      foundImg,
    });
  });

  if (uncachedForGemini.length > 0) {
    if (!ai) {
      usedFallback = true;
    } else {
      try {
        const freshMap = await comparePhotosWithGemini(ai, lostImg, uncachedForGemini);
        uncachedForGemini.forEach((candidate) => {
          const fresh = freshMap.get(candidate.id);
          if (fresh) {
            photoCompareCache.set(candidate.serverHash, fresh);
            photoResultsByFoundId.set(candidate.id, fresh);
            photoUpdates.push({
              foundId: candidate.id,
              pairKey: candidate.pairKey,
              photoScore: fresh.photoScore,
              visualVerdict: fresh.visualVerdict,
            });
          } else {
            usedFallback = true;
          }
        });
      } catch (err) {
        console.error('Gemini photo comparison failed, falling back to basic match:', err.message);
        usedFallback = true;
      }
    }
  }

  const results = activeFound.map((item) => {
    const textResult = basicMatch(lostItem, item);
    const photoResult = photoResultsByFoundId.get(item.id);
    if (!photoResult) {
      return textResult;
    }

    const combinedScore = Math.max(
      0,
      Math.min(100, Math.round(0.45 * textResult.score + 0.55 * photoResult.photoScore))
    );
    const visualReason = VISUAL_REASONS[photoResult.visualVerdict] || VISUAL_REASONS.POSSIBLE;
    return {
      foundId: item.id,
      score: combinedScore,
      reasons: [visualReason, ...textResult.reasons].slice(0, 3),
      isBasicFallback: false,
    };
  });

  const matches = results
    .filter((m) => m.score >= 60)
    .sort((a, b) => b.score - a.score);

  return res.json({ usedFallback, matches, photoUpdates });
});

const VERIFY_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    matched: { type: Type.BOOLEAN },
    verdict: {
      type: Type.STRING,
      enum: ['MATCH', 'VAGUE', 'MISMATCH'],
    },
  },
  required: ['matched', 'verdict'],
};

const VERIFY_MESSAGES = {
  MATCH: 'Your description matches the hidden detail.',
  VAGUE: 'Your answer is too vague — please include specific details.',
  MISMATCH: 'That does not match the recorded hidden detail.',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function verifyOnceWithGemini(ai, hiddenDetail, claimantAnswer) {
  const promptText = [
    'You are verifying ownership of a found item for CampusFind AI.',
    'Compare the finder\'s recorded HIDDEN DETAIL against the CLAIMANT\'S ANSWER.',
    '',
    `HIDDEN DETAIL (GROUND TRUTH): ${hiddenDetail}`,
    `CLAIMANT ANSWER: ${claimantAnswer}`,
    '',
    'RULES:',
    '- Return matched=true and verdict="MATCH" ONLY if the claimant\'s answer clearly matches the specific meaning and identifying specifics of the hidden detail.',
    '- Paraphrases and synonyms are acceptable when specific details match (e.g., "red lightning bolt sticker near charging port" matches "small red lightning sticker on bottom near USB-C port").',
    '- Vague or generic answers MUST FAIL (matched=false, verdict="VAGUE"), such as "a sticker", "some scratch", "initials", "writing on it", "mark on the back", or "something inside" without naming the specific detail.',
    '- Wrong colors, wrong symbols, wrong letters, gibberish, or unrelated guesses MUST FAIL (matched=false, verdict="MISMATCH").',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: GEMINI_MODEL,
    contents: [{ role: 'user', parts: [{ text: promptText }] }],
    config: {
      responseMimeType: 'application/json',
      responseSchema: VERIFY_RESPONSE_SCHEMA,
      temperature: 0.1,
    },
  });

  const parsed = JSON.parse(response.text);
  if (typeof parsed.matched !== 'boolean') {
    throw new Error('Invalid verification response from Gemini');
  }

  const matched = parsed.matched && parsed.verdict === 'MATCH';
  const verdict = matched ? 'MATCH' : parsed.verdict === 'VAGUE' ? 'VAGUE' : 'MISMATCH';

  return {
    matched,
    reason: VERIFY_MESSAGES[verdict],
  };
}

app.post('/api/verify', async (req, res) => {
  const { hiddenDetail, claimantAnswer } = req.body || {};
  const truth = typeof hiddenDetail === 'string' ? hiddenDetail.trim() : '';
  const answer = typeof claimantAnswer === 'string' ? claimantAnswer.trim() : '';

  if (!truth || !answer) {
    return res.status(400).json({
      error: 'BAD_REQUEST',
      message: 'Please describe the hidden detail.',
    });
  }

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(503).json({
      error: 'TRY_AGAIN_LATER',
      message: 'Verification is currently unavailable. Please try again later.',
    });
  }

  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const result = await verifyOnceWithGemini(ai, truth, answer);
      return res.json(result);
    } catch (err) {
      lastErr = err;
      console.error(`Gemini verify attempt ${attempt} failed:`, err.message);
      if (attempt < 2) {
        await sleep(500);
      }
    }
  }

  return res.status(503).json({
    error: 'TRY_AGAIN_LATER',
    message: `Could not reach verification service (${lastErr ? 'temporary error' : 'unavailable'}). Please try again later.`,
  });
});

app.post('/api/desk/auth', (req, res) => {
  const expectedPin = (process.env.DESK_PIN || '').trim();
  if (!expectedPin) {
    return res.status(503).json({
      ok: false,
      error: 'Desk PIN is not configured on the server.',
    });
  }

  const submittedPin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
  const a = Buffer.from(submittedPin, 'utf8');
  const b = Buffer.from(expectedPin, 'utf8');

  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({
      ok: false,
      error: 'Incorrect PIN.',
    });
  }

  return res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`CampusFind AI running at http://localhost:${PORT}`);
});
