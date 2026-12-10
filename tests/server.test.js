const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const app = require('../server');
const {
  basicMatch,
  tokenize,
  parseDataUrl,
  hashPhotoPair,
  photoCompareCache,
  setCachedPhoto,
} = require('../lib/campusfind');
const { rateLimiters } = app.locals;

const SAMPLE_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function requestJson(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = payload
      ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
      : {};
    const req = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(raw);
        } catch {
          json = raw;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

let server;
let port;
const originalEnv = { ...process.env };

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve();
    });
  });
});

test.after(async () => {
  process.env = originalEnv;
  await new Promise((resolve) => server.close(resolve));
});

test.beforeEach(() => {
  photoCompareCache.clear();
  rateLimiters.matchLimiter.reset();
  rateLimiters.verifyLimiter.reset();
  rateLimiters.deskAuthLimiter.reset();
  process.env.GEMINI_API_KEY = '';
  process.env.DESK_PIN = '2468';
});

test('security headers are set and X-Powered-By is disabled', async () => {
  const res = await requestJson(port, 'GET', '/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.ok(res.headers['content-security-policy'].includes("default-src 'self'"));
});

test('parseDataUrl allows safe raster images and rejects SVG/HTML/invalid URLs', () => {
  const ok = parseDataUrl(SAMPLE_PNG);
  assert.equal(ok.mimeType, 'image/png');
  assert.ok(ok.data.length > 0);

  assert.equal(parseDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), null);
  assert.equal(parseDataUrl('data:text/html;base64,PGgxPkZhaWw8L2gxPg=='), null);
  assert.equal(parseDataUrl('javascript:alert(1)'), null);
  assert.equal(parseDataUrl(null), null);
});

test('tokenize removes punctuation and stop words', () => {
  const tokens = tokenize('My black earbuds near the Main Library!!');
  assert.deepEqual(tokens, ['black', 'earbuds', 'main', 'library']);
});

test('basicMatch scores matching items >= 60 and unrelated items < 60', () => {
  const now = new Date().toISOString().slice(0, 16);
  const lost = {
    id: 'l-1',
    category: 'Electronics',
    description: 'Matte black wireless earbuds charging case',
    location: 'Main Library',
    dateTime: now,
  };
  const matchingFound = {
    id: 'f-1',
    category: 'Electronics',
    description: 'Black wireless earbuds case found near study booths',
    location: 'Main Library 2nd Floor',
    dateTime: now,
  };
  const unrelatedFound = {
    id: 'f-2',
    category: 'Water Bottles & Gear',
    description: 'Blue stainless steel insulated water bottle',
    location: 'Recreation Center Gym',
    dateTime: now,
  };

  const high = basicMatch(lost, matchingFound);
  const low = basicMatch(lost, unrelatedFound);

  assert.ok(high.score >= 60 && high.score <= 95);
  assert.equal(high.isBasicFallback, true);
  assert.ok(low.score < 60);
});

test('POST /api/match excludes returned items, uses basic fallback without photo, and uses cachedPhoto', async () => {
  const now = new Date().toISOString().slice(0, 16);

  const noPhotoRes = await requestJson(port, 'POST', '/api/match', {
    lostItem: {
      id: 'l-1',
      category: 'Bags & Wallets',
      description: 'Brown leather cardholder wallet',
      location: 'Student Union',
      dateTime: now,
      imageDataUrl: null,
      returned: false,
    },
    foundItems: [
      {
        id: 'f-active',
        category: 'Bags & Wallets',
        description: 'Slim brown leather cardholder wallet',
        location: 'Student Union Cafeteria',
        dateTime: now,
        imageDataUrl: SAMPLE_PNG,
        returned: false,
      },
      {
        id: 'f-returned',
        category: 'Bags & Wallets',
        description: 'Brown leather cardholder wallet',
        location: 'Student Union',
        dateTime: now,
        imageDataUrl: SAMPLE_PNG,
        returned: true,
      },
    ],
  });

  assert.equal(noPhotoRes.status, 200);
  assert.equal(noPhotoRes.body.usedFallback, true);
  assert.equal(noPhotoRes.body.matches.length, 1);
  assert.equal(noPhotoRes.body.matches[0].foundId, 'f-active');
  assert.equal(noPhotoRes.body.matches[0].isBasicFallback, true);

  const returnedLostRes = await requestJson(port, 'POST', '/api/match', {
    lostItem: {
      id: 'l-ret',
      category: 'Bags & Wallets',
      description: 'Brown leather cardholder wallet',
      location: 'Student Union',
      dateTime: now,
      imageDataUrl: SAMPLE_PNG,
      returned: true,
    },
    foundItems: [
      {
        id: 'f-active',
        category: 'Bags & Wallets',
        description: 'Slim brown leather cardholder wallet',
        location: 'Student Union Cafeteria',
        dateTime: now,
        imageDataUrl: SAMPLE_PNG,
        returned: false,
      },
    ],
  });
  assert.equal(returnedLostRes.status, 200);
  assert.deepEqual(returnedLostRes.body.matches, []);

  const cachedPhotoRes = await requestJson(port, 'POST', '/api/match', {
    lostItem: {
      id: 'l-cached',
      category: 'Bags & Wallets',
      description: 'Brown leather cardholder wallet',
      location: 'Student Union',
      dateTime: now,
      imageDataUrl: SAMPLE_PNG,
      returned: false,
    },
    foundItems: [
      {
        id: 'f-active',
        category: 'Bags & Wallets',
        description: 'Slim brown leather cardholder wallet',
        location: 'Student Union Cafeteria',
        dateTime: now,
        imageDataUrl: null,
        cachedPhoto: { photoScore: 100, visualVerdict: 'STRONG' },
        returned: false,
      },
    ],
  });
  assert.equal(cachedPhotoRes.status, 200);
  assert.equal(cachedPhotoRes.body.usedFallback, false);
  assert.equal(cachedPhotoRes.body.matches[0].isBasicFallback, false);
  assert.equal(cachedPhotoRes.body.matches[0].score, 98);
});

test('POST /api/verify rejects empty input and fails closed with TRY_AGAIN_LATER when key missing', async () => {
  const emptyRes = await requestJson(port, 'POST', '/api/verify', {
    hiddenDetail: 'Red sticker',
    claimantAnswer: '   ',
  });
  assert.equal(emptyRes.status, 400);
  assert.equal(emptyRes.body.error, 'BAD_REQUEST');

  const noKeyRes = await requestJson(port, 'POST', '/api/verify', {
    hiddenDetail: 'Red sticker',
    claimantAnswer: 'Red lightning sticker',
  });
  assert.equal(noKeyRes.status, 503);
  assert.equal(noKeyRes.body.error, 'TRY_AGAIN_LATER');
  assert.equal(noKeyRes.body.matched, undefined);
});

test('POST /api/desk/auth enforces PIN, unset PIN fail-closed, and rate limiting', async () => {
  const wrongRes = await requestJson(port, 'POST', '/api/desk/auth', { pin: '0000' });
  assert.equal(wrongRes.status, 401);
  assert.equal(wrongRes.body.ok, false);

  const rightRes = await requestJson(port, 'POST', '/api/desk/auth', { pin: '2468' });
  assert.equal(rightRes.status, 200);
  assert.equal(rightRes.body.ok, true);

  process.env.DESK_PIN = '';
  const unsetRes = await requestJson(port, 'POST', '/api/desk/auth', { pin: '2468' });
  assert.equal(unsetRes.status, 503);

  process.env.DESK_PIN = '2468';
  rateLimiters.deskAuthLimiter.reset();
  for (let i = 0; i < 10; i += 1) {
    await requestJson(port, 'POST', '/api/desk/auth', { pin: '0000' });
  }
  const limitedRes = await requestJson(port, 'POST', '/api/desk/auth', { pin: '2468' });
  assert.equal(limitedRes.status, 429);
  assert.equal(limitedRes.body.error, 'RATE_LIMITED');
});

test('photoCompareCache bounds size via setCachedPhoto', () => {
  for (let i = 0; i < 510; i += 1) {
    setCachedPhoto(hashPhotoPair(`a-${i}`, `b-${i}`), { photoScore: 80, visualVerdict: 'STRONG' });
  }
  assert.equal(photoCompareCache.size, 500);
});
