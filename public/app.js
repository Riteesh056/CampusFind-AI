(() => {
  const STORAGE_KEY = 'campusfind_state_v1';
  const MAX_IMAGE_DIM = 800;
  const JPEG_QUALITY = 0.78;

  const views = {
    home: document.getElementById('view-home'),
    lost: document.getElementById('view-lost'),
    found: document.getElementById('view-found'),
    matches: document.getElementById('view-matches'),
    verify: document.getElementById('view-verify'),
    saved: document.getElementById('view-saved'),
    desk: document.getElementById('view-desk'),
  };
  const MAX_VERIFY_ATTEMPTS = 3;

  let lostImageDataUrl = null;
  let foundImageDataUrl = null;
  let toastTimer = null;
  let deskUnlocked = false;
  let deskActiveClaimKey = null;

  function toLocalDatetimeInputValue(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function buildSeedState() {
    const now = Date.now();
    const samples = (window.CAMPUSFIND_SAMPLE_FOUND || []).map((item) => {
      const dt = new Date(now - (item.hoursAgo || 1) * 3600 * 1000);
      return {
        id: item.id,
        category: item.category,
        description: item.description,
        location: item.location,
        dateTime: toLocalDatetimeInputValue(dt),
        hiddenDetail: item.hiddenDetail,
        imageDataUrl: item.imageDataUrl,
        returned: false,
        returnedAt: null,
        isSample: true,
        createdAt: dt.toISOString(),
      };
    });

    return {
      foundItems: samples,
      lostItems: [],
      claims: {},
      photoCache: {},
      uiSession: { view: 'home', lostId: null, matchResult: null, verifyTarget: null },
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const seeded = buildSeedState();
        saveState(seeded);
        return seeded;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.foundItems) || !Array.isArray(parsed.lostItems)) {
        throw new Error('Invalid state');
      }
      if (!parsed.claims || typeof parsed.claims !== 'object') {
        parsed.claims = {};
      }
      if (!parsed.photoCache || typeof parsed.photoCache !== 'object') {
        parsed.photoCache = {};
      }
      if (!parsed.uiSession || typeof parsed.uiSession !== 'object') {
        parsed.uiSession = { view: 'home', lostId: null, matchResult: null, verifyTarget: null };
      }
      return parsed;
    } catch {
      const seeded = buildSeedState();
      saveState(seeded);
      return seeded;
    }
  }

  function saveState(state) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function resetState() {
    const seeded = buildSeedState();
    saveState(seeded);
    deskActiveClaimKey = null;
    updateHomeStats();
    showToast('Sample data reset (4 found items restored).');
  }

  function showToast(message) {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.add('hidden');
    }, 2800);
  }

  function showView(name, { persistSession = true } = {}) {
    Object.entries(views).forEach(([key, el]) => {
      const active = key === name;
      el.classList.toggle('active', active);
      el.setAttribute('aria-hidden', String(!active));
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (persistSession && (name === 'home' || name === 'lost' || name === 'found' || name === 'desk')) {
      const state = loadState();
      state.uiSession = { view: name === 'home' ? 'home' : 'home', lostId: null, matchResult: null, verifyTarget: null };
      saveState(state);
    }
    if (name === 'home') {
      updateHomeStats();
    }
  }

  function updateHomeStats() {
    const state = loadState();
    const activeFound = state.foundItems.filter((item) => !item.returned).length;
    const activeLost = state.lostItems.filter((item) => !item.returned).length;
    const statsEl = document.getElementById('home-stats');
    statsEl.textContent = `${activeFound} active found item${activeFound === 1 ? '' : 's'} · ${activeLost} active lost report${activeLost === 1 ? '' : 's'}`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  function estimateDataUrlBytes(dataUrl) {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return 0;
    const base64 = dataUrl.slice(commaIdx + 1);
    return Math.round((base64.length * 3) / 4);
  }

  function resizeImageFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) {
        reject(new Error('Please choose a valid image file.'));
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read the selected image.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
        img.onload = () => {
          let { width, height } = img;
          const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(width, height));
          const targetW = Math.max(1, Math.round(width * scale));
          const targetH = Math.max(1, Math.round(height * scale));

          const canvas = document.createElement('canvas');
          canvas.width = targetW;
          canvas.height = targetH;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, targetW, targetH);
          ctx.drawImage(img, 0, 0, targetW, targetH);

          const dataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
          resolve({
            dataUrl,
            width: targetW,
            height: targetH,
            bytes: estimateDataUrlBytes(dataUrl),
          });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function setupImageInput({
    inputId,
    previewWrapId,
    previewImgId,
    metaId,
    clearBtnId,
    errorBoxId,
    onUpdate,
  }) {
    const input = document.getElementById(inputId);
    const wrap = document.getElementById(previewWrapId);
    const img = document.getElementById(previewImgId);
    const meta = document.getElementById(metaId);
    const clearBtn = document.getElementById(clearBtnId);
    const errorBox = document.getElementById(errorBoxId);

    function clear() {
      input.value = '';
      img.removeAttribute('src');
      meta.textContent = '';
      wrap.classList.remove('visible');
      onUpdate(null);
    }

    input.addEventListener('change', async () => {
      errorBox.classList.add('hidden');
      const file = input.files && input.files[0];
      if (!file) {
        clear();
        return;
      }
      try {
        const resized = await resizeImageFile(file);
        img.src = resized.dataUrl;
        meta.textContent = `Resized to ${resized.width}×${resized.height} (${formatBytes(resized.bytes)})`;
        wrap.classList.add('visible');
        onUpdate(resized.dataUrl);
      } catch (err) {
        clear();
        errorBox.textContent = err.message || 'Image processing failed.';
        errorBox.classList.remove('hidden');
      }
    });

    clearBtn.addEventListener('click', clear);
    return { clear };
  }

  function showFormError(boxId, msg) {
    const box = document.getElementById(boxId);
    if (!msg) {
      box.textContent = '';
      box.classList.add('hidden');
      return;
    }
    box.textContent = msg;
    box.classList.remove('hidden');
  }

  function renderSavedSummary({ type, item }) {
    const banner = document.getElementById('saved-banner');
    const details = document.getElementById('saved-details');
    details.innerHTML = '';

    if (type === 'lost') {
      banner.textContent =
        'Lost item report saved to localStorage. (AI matching view will appear here in Step 2.)';
    } else {
      banner.textContent =
        'Found item report saved to localStorage with its hidden verification detail.';
    }

    const rows = [
      ['Type', type === 'lost' ? 'Lost Item' : 'Found Item'],
      ['Category', item.category],
      ['Description', item.description],
      ['Location', item.location],
      ['Date & Time', item.dateTime.replace('T', ' ')],
      ['Photo attached', item.imageDataUrl ? `Yes (${formatBytes(estimateDataUrlBytes(item.imageDataUrl))})` : 'No'],
    ];

    if (type === 'found') {
      rows.push(['Hidden detail', 'Saved privately (hidden from claimants)']);
    }

    rows.forEach(([label, value]) => {
      const row = document.createElement('div');
      row.className = 'summary-item';
      const strong = document.createElement('strong');
      strong.textContent = label;
      const span = document.createElement('span');
      span.textContent = value;
      span.style.textAlign = 'right';
      row.append(strong, span);
      details.appendChild(row);
    });

    if (item.imageDataUrl) {
      const img = document.createElement('img');
      img.src = item.imageDataUrl;
      img.alt = 'Saved item preview';
      img.className = 'image-preview';
      img.style.marginTop = '8px';
      details.appendChild(img);
    }

    showView('saved');
  }

  function makeId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function getClaimKey(lostId, foundId) {
    return `${lostId}__${foundId}`;
  }

  function generateClaimCode(existingClaims) {
    const used = new Set(
      Object.values(existingClaims || {})
        .map((c) => c && c.claimCode)
        .filter(Boolean)
    );
    for (let i = 0; i < 25; i += 1) {
      const code = String(Math.floor(100000 + Math.random() * 900000));
      if (!used.has(code)) return code;
    }
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  function renderMatchesView(lostItem, matchResult, { persistSession = true } = {}) {
    const summaryEl = document.getElementById('matches-query-summary');
    const fallbackBanner = document.getElementById('matches-fallback-banner');
    const loadingEl = document.getElementById('matches-loading');
    const listEl = document.getElementById('matches-list');

    summaryEl.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = `${lostItem.category} · ${lostItem.location}`;
    const descP = document.createElement('div');
    descP.textContent = lostItem.description;
    descP.style.marginTop = '4px';
    summaryEl.append(strong, descP);

    loadingEl.classList.add('hidden');
    fallbackBanner.classList.toggle('hidden', !matchResult.usedFallback);
    listEl.innerHTML = '';

    const latestState = loadState();
    if (persistSession) {
      latestState.uiSession = {
        view: 'matches',
        lostId: lostItem.id,
        matchResult,
        verifyTarget: null,
      };
      saveState(latestState);
    }

    const activeFoundIds = new Set(
      latestState.foundItems.filter((f) => !f.returned).map((f) => f.id)
    );
    const matches = (Array.isArray(matchResult.matches) ? matchResult.matches : []).filter((m) =>
      activeFoundIds.has(m.foundId)
    );

    if (matches.length === 0) {
      const emptyCard = document.createElement('div');
      emptyCard.className = 'card';
      emptyCard.innerHTML = `
        <p style="margin: 0 0 8px; font-weight: 600;">No strong matches found (score 60+).</p>
        <p class="field-hint" style="margin: 0 0 14px;">
          Found photos and descriptions stay hidden for privacy. Check back later or visit the campus security desk.
        </p>
        <button type="button" class="btn btn-secondary" data-go-home>Back to Home</button>
      `;
      emptyCard.querySelector('[data-go-home]').addEventListener('click', () => showView('home'));
      listEl.appendChild(emptyCard);
      showView('matches', { persistSession: false });
      return;
    }

    matches.forEach((match, index) => {
      const card = document.createElement('div');
      card.className = 'card match-card';

      const top = document.createElement('div');
      top.className = 'match-card-top';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'match-title-group';
      const title = document.createElement('h2');
      title.className = 'match-title';
      title.textContent = `Possible Match #${index + 1}`;
      titleGroup.appendChild(title);

      if (match.isBasicFallback) {
        const badge = document.createElement('span');
        badge.className = 'badge-basic';
        badge.textContent = 'Basic match';
        titleGroup.appendChild(badge);
      }

      const RING_CIRCUMFERENCE = 119.38;
      const clampedScore = Math.max(0, Math.min(100, Number(match.score) || 0));
      const targetOffset = RING_CIRCUMFERENCE * (1 - clampedScore / 100);

      const scoreWrap = document.createElement('div');
      scoreWrap.className = 'score-ring-wrap';
      scoreWrap.setAttribute('aria-label', `Match score ${clampedScore} out of 100`);

      const ring = document.createElement('div');
      ring.className = 'score-ring';

      const svgNs = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNs, 'svg');
      svg.setAttribute('viewBox', '0 0 48 48');
      svg.setAttribute('class', 'score-ring-svg');
      svg.setAttribute('aria-hidden', 'true');

      const track = document.createElementNS(svgNs, 'circle');
      track.setAttribute('cx', '24');
      track.setAttribute('cy', '24');
      track.setAttribute('r', '19');
      track.setAttribute('class', 'score-ring-track');

      const fill = document.createElementNS(svgNs, 'circle');
      fill.setAttribute('cx', '24');
      fill.setAttribute('cy', '24');
      fill.setAttribute('r', '19');
      fill.setAttribute('class', `score-ring-fill${clampedScore >= 80 ? ' high' : ''}`);

      svg.append(track, fill);

      const valueEl = document.createElement('span');
      valueEl.className = 'score-ring-value';
      valueEl.textContent = String(clampedScore);

      ring.append(svg, valueEl);

      const denomEl = document.createElement('span');
      denomEl.className = 'score-ring-denom';
      denomEl.textContent = '/ 100';

      scoreWrap.append(ring, denomEl);

      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        fill.style.strokeDashoffset = String(targetOffset);
      } else {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            fill.style.strokeDashoffset = String(targetOffset);
          });
        });
      }

      top.append(titleGroup, scoreWrap);

      const reasonsList = document.createElement('ul');
      reasonsList.className = 'match-reasons';
      (match.reasons || []).forEach((reason) => {
        const li = document.createElement('li');
        li.textContent = reason;
        reasonsList.appendChild(li);
      });

      const privacyNote = document.createElement('p');
      privacyNote.className = 'privacy-note';
      privacyNote.textContent = 'Photo, description, and hidden detail are kept private until verified.';

      const claim = latestState.claims[getClaimKey(lostItem.id, match.foundId)];
      const actionWrap = document.createElement('div');

      if (claim && claim.claimCode) {
        const verifiedBanner = document.createElement('div');
        verifiedBanner.className = 'alert alert-success';
        verifiedBanner.style.marginBottom = '0';
        verifiedBanner.textContent = `Verified! Claim code: ${claim.claimCode}`;
        actionWrap.appendChild(verifiedBanner);
      } else if (claim && claim.status === 'rejected') {
        const rejectedBanner = document.createElement('div');
        rejectedBanner.className = 'alert alert-error';
        rejectedBanner.style.marginBottom = '0';
        rejectedBanner.textContent = 'This claim was rejected by the security desk.';
        actionWrap.appendChild(rejectedBanner);
      } else if (claim && (claim.blocked || claim.status === 'manual_review')) {
        const blockedBanner = document.createElement('div');
        blockedBanner.className = 'alert alert-warning';
        blockedBanner.style.marginBottom = '0';
        blockedBanner.textContent = 'Manual check needed at the security desk.';
        actionWrap.appendChild(blockedBanner);
      } else {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-primary';
        const attemptsUsed = claim ? claim.attempts || 0 : 0;
        btn.textContent =
          attemptsUsed > 0
            ? `Verify this is mine (${MAX_VERIFY_ATTEMPTS - attemptsUsed} left)`
            : 'Verify this is mine';
        btn.addEventListener('click', () => {
          openVerifyView(lostItem.id, match, index + 1);
        });
        actionWrap.appendChild(btn);
      }

      card.append(top, reasonsList, privacyNote, actionWrap);
      listEl.appendChild(card);
    });

    showView('matches', { persistSession: false });
  }

  function renderVerifyState(lostId, foundId, rank, score) {
    const state = loadState();
    const claimKey = getClaimKey(lostId, foundId);
    const claim = state.claims[claimKey] || {
      lostId,
      foundId,
      attempts: 0,
      blocked: false,
      status: 'pending',
      claimCode: null,
      lastFeedback: '',
      lastFeedbackType: '',
    };

    const labelEl = document.getElementById('verify-match-label');
    const pillEl = document.getElementById('verify-attempts-pill');
    const feedbackEl = document.getElementById('verify-feedback');
    const formEl = document.getElementById('verify-form');
    const blockedEl = document.getElementById('verify-blocked');
    const blockedMsgEl = document.getElementById('verify-blocked-msg');
    const successEl = document.getElementById('verify-success');
    const codeEl = document.getElementById('verify-claim-code');

    labelEl.textContent = `Possible Match #${rank} · ${score} / 100`;

    const remaining = Math.max(0, MAX_VERIFY_ATTEMPTS - (claim.attempts || 0));
    if (claim.claimCode) {
      pillEl.textContent = 'Verified';
    } else if (claim.status === 'rejected') {
      pillEl.textContent = 'Rejected';
    } else if (claim.blocked || claim.status === 'manual_review') {
      pillEl.textContent = 'Manual check';
    } else {
      pillEl.textContent = `${remaining} attempt${remaining === 1 ? '' : 's'} left`;
    }

    feedbackEl.classList.add('hidden');
    feedbackEl.className = 'alert hidden';
    formEl.classList.add('hidden');
    blockedEl.classList.add('hidden');
    successEl.classList.add('hidden');

    if (claim.claimCode) {
      codeEl.textContent = claim.claimCode;
      successEl.classList.remove('hidden');
    } else if (claim.status === 'rejected') {
      blockedMsgEl.className = 'alert alert-error';
      blockedMsgEl.textContent = 'This claim was rejected by the security desk.';
      blockedEl.classList.remove('hidden');
    } else if (claim.blocked || claim.status === 'manual_review') {
      blockedMsgEl.className = 'alert alert-warning';
      blockedMsgEl.textContent =
        'Manual check needed at the security desk. (3 of 3 secret-detail attempts failed.)';
      blockedEl.classList.remove('hidden');
    } else {
      formEl.classList.remove('hidden');
      if (claim.lastFeedback) {
        feedbackEl.textContent = claim.lastFeedback;
        feedbackEl.className = `alert ${
          claim.lastFeedbackType === 'warning' ? 'alert-warning' : 'alert-error'
        }`;
      }
    }
  }

  function openVerifyView(lostId, match, rank) {
    const state = loadState();
    state.uiSession = {
      view: 'verify',
      lostId,
      matchResult: state.uiSession ? state.uiSession.matchResult : null,
      verifyTarget: {
        foundId: match.foundId,
        rank,
        score: match.score,
      },
    };
    saveState(state);

    document.getElementById('verify-answer').value = '';
    const submitBtn = document.getElementById('verify-submit');
    submitBtn.disabled = false;
    submitBtn.textContent = 'Check Hidden Detail';

    renderVerifyState(lostId, match.foundId, rank, match.score);
    showView('verify', { persistSession: false });
  }

  function returnToMatches() {
    const state = loadState();
    const session = state.uiSession || {};
    const lostItem = state.lostItems.find((item) => item.id === session.lostId && !item.returned);
    if (lostItem && session.matchResult) {
      renderMatchesView(lostItem, session.matchResult);
    } else {
      showView('home');
    }
  }

  function hashString(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  function getPhotoPairKey(lostImg, foundImg) {
    if (!lostImg || !foundImg) return null;
    return `${hashString(lostImg)}_${lostImg.length}__${hashString(foundImg)}_${foundImg.length}`;
  }

  async function runMatching(lostItem) {
    const summaryEl = document.getElementById('matches-query-summary');
    const fallbackBanner = document.getElementById('matches-fallback-banner');
    const loadingEl = document.getElementById('matches-loading');
    const listEl = document.getElementById('matches-list');

    if (lostItem.returned) {
      showView('home');
      return;
    }

    summaryEl.innerHTML = '';
    const strong = document.createElement('strong');
    strong.textContent = `${lostItem.category} · ${lostItem.location}`;
    const descP = document.createElement('div');
    descP.textContent = lostItem.description;
    descP.style.marginTop = '4px';
    summaryEl.append(strong, descP);

    fallbackBanner.classList.add('hidden');
    listEl.innerHTML = '';
    loadingEl.classList.remove('hidden');
    showView('matches', { persistSession: false });

    const state = loadState();
    const photoCache = state.photoCache || {};

    const activeFound = state.foundItems
      .filter((item) => !item.returned)
      .map(({ id, category, description, location, dateTime, imageDataUrl, returned }) => {
        const pairKey = getPhotoPairKey(lostItem.imageDataUrl, imageDataUrl);
        const cachedPhoto = pairKey && photoCache[pairKey] ? photoCache[pairKey] : null;
        return {
          id,
          category,
          description,
          location,
          dateTime,
          imageDataUrl: cachedPhoto ? null : imageDataUrl,
          pairKey,
          cachedPhoto,
          returned,
        };
      });

    try {
      const resp = await fetch('/api/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lostItem, foundItems: activeFound }),
      });
      if (!resp.ok) {
        throw new Error(`Match request failed (${resp.status})`);
      }
      const data = await resp.json();
      if (Array.isArray(data.photoUpdates) && data.photoUpdates.length > 0) {
        const latest = loadState();
        data.photoUpdates.forEach((u) => {
          if (u && u.pairKey && typeof u.photoScore === 'number' && u.visualVerdict) {
            latest.photoCache[u.pairKey] = {
              photoScore: u.photoScore,
              visualVerdict: u.visualVerdict,
            };
          }
        });
        saveState(latest);
      }
      renderMatchesView(lostItem, data);
    } catch {
      loadingEl.classList.add('hidden');
      const errCard = document.createElement('div');
      errCard.className = 'card';
      errCard.innerHTML =
        '<div class="alert alert-error" style="margin-bottom: 0;">Could not reach the matching server. Please try again.</div>';
      listEl.appendChild(errCard);
    }
  }

  // Initialize forms and image handlers
  const lostImageCtrl = setupImageInput({
    inputId: 'lost-image',
    previewWrapId: 'lost-preview-wrap',
    previewImgId: 'lost-preview',
    metaId: 'lost-image-meta',
    clearBtnId: 'lost-clear-img',
    errorBoxId: 'lost-error',
    onUpdate: (url) => {
      lostImageDataUrl = url;
    },
  });

  const foundImageCtrl = setupImageInput({
    inputId: 'found-image',
    previewWrapId: 'found-preview-wrap',
    previewImgId: 'found-preview',
    metaId: 'found-image-meta',
    clearBtnId: 'found-clear-img',
    errorBoxId: 'found-error',
    onUpdate: (url) => {
      foundImageDataUrl = url;
    },
  });

  function openLostForm() {
    document.getElementById('lost-form').reset();
    lostImageCtrl.clear();
    showFormError('lost-error', '');
    document.getElementById('lost-datetime').value = toLocalDatetimeInputValue(new Date());
    showView('lost');
  }

  function openFoundForm() {
    document.getElementById('found-form').reset();
    foundImageCtrl.clear();
    showFormError('found-error', '');
    document.getElementById('found-datetime').value = toLocalDatetimeInputValue(new Date());
    showView('found');
  }

  // Quick location chips
  document.querySelectorAll('.chip-row').forEach((row) => {
    const targetId = row.getAttribute('data-chip-target');
    row.addEventListener('click', (e) => {
      const btn = e.target.closest('.chip');
      if (!btn) return;
      document.getElementById(targetId).value = btn.textContent.trim();
    });
  });

  // Navigation
  document.getElementById('nav-home').addEventListener('click', () => showView('home'));
  document.getElementById('nav-desk').addEventListener('click', openDeskView);
  document.getElementById('btn-go-lost').addEventListener('click', openLostForm);
  document.getElementById('btn-go-found').addEventListener('click', openFoundForm);
  document.getElementById('btn-reset-data').addEventListener('click', resetState);
  document.querySelectorAll('[data-go-home]').forEach((btn) => {
    btn.addEventListener('click', () => showView('home'));
  });

  // Lost form submit
  document.getElementById('lost-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const category = document.getElementById('lost-category').value.trim();
    const description = document.getElementById('lost-description').value.trim();
    const location = document.getElementById('lost-location').value.trim();
    const dateTime = document.getElementById('lost-datetime').value.trim();

    if (!category || !description || !location || !dateTime) {
      showFormError('lost-error', 'Please fill in category, description, location, and date/time.');
      return;
    }

    const state = loadState();
    const item = {
      id: makeId('lost'),
      category,
      description,
      location,
      dateTime,
      imageDataUrl: lostImageDataUrl,
      returned: false,
      returnedAt: null,
      createdAt: new Date().toISOString(),
    };

    state.lostItems.unshift(item);
    saveState(state);
    showToast('Lost item report saved.');
    runMatching(item);
  });

  // Found form submit
  document.getElementById('found-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const category = document.getElementById('found-category').value.trim();
    const description = document.getElementById('found-description').value.trim();
    const location = document.getElementById('found-location').value.trim();
    const dateTime = document.getElementById('found-datetime').value.trim();
    const hiddenDetail = document.getElementById('found-hidden-detail').value.trim();

    if (!foundImageDataUrl) {
      showFormError('found-error', 'Please attach a photo of the found item.');
      return;
    }
    if (!category || !description || !location || !dateTime) {
      showFormError('found-error', 'Please fill in category, description, location, and date/time.');
      return;
    }
    if (hiddenDetail.length < 3) {
      showFormError(
        'found-error',
        'Please enter a specific hidden detail (at least 3 characters) to verify the owner.'
      );
      return;
    }

    const state = loadState();
    const item = {
      id: makeId('found'),
      category,
      description,
      location,
      dateTime,
      hiddenDetail,
      imageDataUrl: foundImageDataUrl,
      returned: false,
      returnedAt: null,
      isSample: false,
      createdAt: new Date().toISOString(),
    };

    state.foundItems.unshift(item);
    saveState(state);
    showToast('Found item report saved.');
    renderSavedSummary({ type: 'found', item });
  });

  // Back to matches buttons
  document.getElementById('btn-back-to-matches').addEventListener('click', returnToMatches);
  document.querySelectorAll('[data-go-matches]').forEach((btn) => {
    btn.addEventListener('click', returnToMatches);
  });

  // Verify form submit
  document.getElementById('verify-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const state = loadState();
    const session = state.uiSession || {};
    const target = session.verifyTarget;
    if (!session.lostId || !target || !target.foundId) {
      showView('home');
      return;
    }

    const foundItem = state.foundItems.find((f) => f.id === target.foundId && !f.returned);
    if (!foundItem) {
      showToast('This item is no longer available.');
      returnToMatches();
      return;
    }

    const claimKey = getClaimKey(session.lostId, target.foundId);
    const existingClaim = state.claims[claimKey] || {
      lostId: session.lostId,
      foundId: target.foundId,
      attempts: 0,
      blocked: false,
      claimCode: null,
      lastFeedback: '',
      lastFeedbackType: '',
    };

    if (existingClaim.blocked || existingClaim.claimCode) {
      renderVerifyState(session.lostId, target.foundId, target.rank, target.score);
      return;
    }

    const answer = document.getElementById('verify-answer').value.trim();
    const feedbackEl = document.getElementById('verify-feedback');
    if (!answer) {
      feedbackEl.textContent = 'Please describe the hidden detail first.';
      feedbackEl.className = 'alert alert-error';
      return;
    }

    const submitBtn = document.getElementById('verify-submit');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Checking...';
    feedbackEl.classList.add('hidden');

    try {
      const resp = await fetch('/api/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hiddenDetail: foundItem.hiddenDetail,
          claimantAnswer: answer,
        }),
      });

      const data = await resp.json().catch(() => ({}));

      if (!resp.ok || data.error === 'TRY_AGAIN_LATER') {
        existingClaim.lastFeedback = 'Verification is temporarily unavailable. Please try again later.';
        existingClaim.lastFeedbackType = 'warning';
        const latest = loadState();
        latest.claims[claimKey] = existingClaim;
        saveState(latest);
        renderVerifyState(session.lostId, target.foundId, target.rank, target.score);
        return;
      }

      const latest = loadState();
      const claim = latest.claims[claimKey] || existingClaim;

      if (data.matched === true) {
        claim.claimCode = generateClaimCode(latest.claims);
        claim.status = 'verified';
        claim.verifiedAt = new Date().toISOString();
        claim.lastFeedback = '';
        claim.lastFeedbackType = '';
        latest.claims[claimKey] = claim;
        saveState(latest);
        showToast('Verified! Claim code generated.');
        renderVerifyState(session.lostId, target.foundId, target.rank, target.score);
      } else {
        claim.attempts = (claim.attempts || 0) + 1;
        if (claim.attempts >= MAX_VERIFY_ATTEMPTS) {
          claim.blocked = true;
          claim.status = 'manual_review';
          claim.blockedAt = new Date().toISOString();
          claim.lastFeedback = '';
          claim.lastFeedbackType = '';
        } else {
          const left = MAX_VERIFY_ATTEMPTS - claim.attempts;
          claim.lastFeedback = `${data.reason || 'That does not match the hidden detail.'} (${left} attempt${left === 1 ? '' : 's'} left.)`;
          claim.lastFeedbackType = 'error';
        }
        latest.claims[claimKey] = claim;
        saveState(latest);
        renderVerifyState(session.lostId, target.foundId, target.rank, target.score);
      }
    } catch {
      const latest = loadState();
      const claim = latest.claims[claimKey] || existingClaim;
      claim.lastFeedback = 'Could not reach verification server. Please try again later.';
      claim.lastFeedbackType = 'warning';
      latest.claims[claimKey] = claim;
      saveState(latest);
      renderVerifyState(session.lostId, target.foundId, target.rank, target.score);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Check Hidden Detail';
    }
  });

  // Security Desk
  function renderDeskManualList() {
    const listEl = document.getElementById('desk-manual-list');
    const countEl = document.getElementById('desk-manual-count');
    const state = loadState();

    const pending = Object.entries(state.claims)
      .map(([claimKey, claim]) => {
        if (!claim || claim.status !== 'manual_review') return null;
        const lostItem = state.lostItems.find((i) => i.id === claim.lostId && !i.returned);
        const foundItem = state.foundItems.find((i) => i.id === claim.foundId && !i.returned);
        if (!lostItem || !foundItem) return null;
        return { claimKey, claim, lostItem, foundItem };
      })
      .filter(Boolean);

    countEl.textContent = `${pending.length} pending`;
    listEl.innerHTML = '';

    if (pending.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'field-hint';
      empty.style.margin = '0';
      empty.textContent = 'No claims waiting for manual check.';
      listEl.appendChild(empty);
      return;
    }

    pending.forEach(({ claimKey, lostItem, foundItem }) => {
      const wrapper = document.createElement('div');
      wrapper.className = 'desk-manual-item';

      const compareGrid = document.createElement('div');
      compareGrid.className = 'desk-compare-grid';
      compareGrid.appendChild(
        buildDeskReportCard({
          title: 'Lost Report',
          item: lostItem,
        })
      );
      compareGrid.appendChild(
        buildDeskReportCard({
          title: 'Found Report',
          item: foundItem,
        })
      );

      const actionRow = document.createElement('div');
      actionRow.className = 'desk-action-row';

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'btn btn-found';
      approveBtn.textContent = 'Approve';
      approveBtn.addEventListener('click', () => {
        const latest = loadState();
        const target = latest.claims[claimKey];
        if (!target) return;
        target.status = 'approved';
        target.blocked = false;
        target.claimCode = generateClaimCode(latest.claims);
        target.approvedAt = new Date().toISOString();
        saveState(latest);

        deskActiveClaimKey = claimKey;
        document.getElementById('desk-code-input').value = target.claimCode;
        renderDeskManualList();
        renderDeskClaimResult(claimKey);
        showToast(`Approved! Claim code: ${target.claimCode}`);
      });

      const rejectBtn = document.createElement('button');
      rejectBtn.type = 'button';
      rejectBtn.className = 'btn btn-danger';
      rejectBtn.textContent = 'Reject';
      rejectBtn.addEventListener('click', () => {
        const latest = loadState();
        const target = latest.claims[claimKey];
        if (!target) return;
        target.status = 'rejected';
        target.blocked = true;
        target.rejectedAt = new Date().toISOString();
        saveState(latest);

        renderDeskManualList();
        showToast('Claim rejected.');
      });

      actionRow.append(approveBtn, rejectBtn);
      wrapper.append(compareGrid, actionRow);
      listEl.appendChild(wrapper);
    });
  }

  function renderDeskViewState() {
    const pinCard = document.getElementById('desk-pin-card');
    const panel = document.getElementById('desk-panel');
    const pinError = document.getElementById('desk-pin-error');
    const lookupError = document.getElementById('desk-lookup-error');
    const resultEl = document.getElementById('desk-result');

    pinError.classList.add('hidden');
    lookupError.classList.add('hidden');

    if (!deskUnlocked) {
      pinCard.classList.remove('hidden');
      panel.classList.add('hidden');
      resultEl.classList.add('hidden');
      document.getElementById('desk-pin-input').value = '';
    } else {
      pinCard.classList.add('hidden');
      panel.classList.remove('hidden');
      renderDeskManualList();
      if (deskActiveClaimKey) {
        renderDeskClaimResult(deskActiveClaimKey);
      } else {
        resultEl.classList.add('hidden');
      }
    }
  }

  function openDeskView() {
    renderDeskViewState();
    showView('desk');
  }

  function buildDeskReportCard({ title, badgeText, item, extraHiddenDetail }) {
    const card = document.createElement('div');
    card.className = 'card desk-report-card';

    const heading = document.createElement('h2');
    heading.className = 'desk-report-heading';
    heading.textContent = badgeText ? `${title} · ${badgeText}` : title;
    card.appendChild(heading);

    if (item.imageDataUrl) {
      const img = document.createElement('img');
      img.src = item.imageDataUrl;
      img.alt = `${title} photo`;
      img.className = 'desk-report-img';
      card.appendChild(img);
    } else {
      const noImg = document.createElement('div');
      noImg.className = 'field-hint';
      noImg.textContent = 'No photo attached';
      card.appendChild(noImg);
    }

    const meta = document.createElement('div');
    meta.className = 'desk-meta-list';

    const rows = [
      ['Category', item.category],
      ['Description', item.description],
      ['Location', item.location],
      ['Date & Time', (item.dateTime || '').replace('T', ' ')],
    ];
    rows.forEach(([k, v]) => {
      const row = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = `${k}: `;
      row.append(strong, document.createTextNode(v || '-'));
      meta.appendChild(row);
    });

    card.appendChild(meta);

    if (extraHiddenDetail) {
      const box = document.createElement('div');
      box.className = 'hidden-detail-box';
      box.style.fontSize = '0.88rem';
      const strong = document.createElement('strong');
      strong.textContent = 'Hidden detail: ';
      box.append(strong, document.createTextNode(extraHiddenDetail));
      card.appendChild(box);
    }

    return card;
  }

  function renderDeskClaimResult(claimKey) {
    const state = loadState();
    const claim = state.claims[claimKey];
    const lookupError = document.getElementById('desk-lookup-error');
    const resultEl = document.getElementById('desk-result');
    const bannerEl = document.getElementById('desk-status-banner');
    const gridEl = document.getElementById('desk-compare-grid');
    const returnCard = document.getElementById('desk-return-card');
    const returnBtn = document.getElementById('desk-mark-returned-btn');

    if (!claim) {
      deskActiveClaimKey = null;
      resultEl.classList.add('hidden');
      return;
    }

    const lostItem = state.lostItems.find((i) => i.id === claim.lostId);
    const foundItem = state.foundItems.find((i) => i.id === claim.foundId);

    if (!lostItem || !foundItem) {
      lookupError.textContent = 'The lost or found report for this claim is missing from local storage.';
      lookupError.classList.remove('hidden');
      resultEl.classList.add('hidden');
      return;
    }

    lookupError.classList.add('hidden');
    gridEl.innerHTML = '';

    gridEl.appendChild(
      buildDeskReportCard({
        title: 'Lost Report',
        badgeText: lostItem.returned ? 'Returned' : 'Active',
        item: lostItem,
      })
    );
    gridEl.appendChild(
      buildDeskReportCard({
        title: 'Found Report',
        badgeText: foundItem.returned ? 'Returned' : 'Active',
        item: foundItem,
        extraHiddenDetail: foundItem.hiddenDetail,
      })
    );

    if (foundItem.returned && lostItem.returned) {
      bannerEl.className = 'alert alert-success';
      bannerEl.style.marginBottom = '0';
      bannerEl.textContent = `Returned (claim code ${claim.claimCode}). Both lost and found reports are excluded from future matches.`;
      returnCard.classList.add('hidden');
    } else if (foundItem.returned) {
      bannerEl.className = 'alert alert-success';
      bannerEl.style.marginBottom = '0';
      bannerEl.textContent = `Found item already marked returned (claim code ${claim.claimCode}).`;
      returnCard.classList.add('hidden');
    } else {
      bannerEl.className = 'alert alert-info';
      bannerEl.style.marginBottom = '0';
      bannerEl.textContent = `Claim code ${claim.claimCode} — compare reports and hand over item.`;
      returnCard.classList.remove('hidden');
      returnBtn.disabled = false;
    }

    resultEl.classList.remove('hidden');
  }

  document.getElementById('desk-pin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pinInput = document.getElementById('desk-pin-input');
    const pinError = document.getElementById('desk-pin-error');
    const submitBtn = document.getElementById('desk-pin-submit');
    const pin = pinInput.value.trim();

    pinError.classList.add('hidden');
    if (!pin) {
      pinError.textContent = 'Please enter the staff PIN.';
      pinError.classList.remove('hidden');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Checking...';
    try {
      const resp = await fetch('/api/desk/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        pinError.textContent = data.error || 'Incorrect PIN.';
        pinError.classList.remove('hidden');
        return;
      }

      deskUnlocked = true;
      renderDeskViewState();
      document.getElementById('desk-code-input').focus();
    } catch {
      pinError.textContent = 'Could not reach server to check PIN.';
      pinError.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Unlock Desk';
    }
  });

  document.getElementById('desk-lock-btn').addEventListener('click', () => {
    deskUnlocked = false;
    deskActiveClaimKey = null;
    document.getElementById('desk-code-input').value = '';
    renderDeskViewState();
  });

  document.getElementById('desk-lookup-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const codeInput = document.getElementById('desk-code-input');
    const lookupError = document.getElementById('desk-lookup-error');
    const resultEl = document.getElementById('desk-result');
    const code = codeInput.value.trim();

    lookupError.classList.add('hidden');
    if (!/^\d{6}$/.test(code)) {
      lookupError.textContent = 'Please enter a valid 6-digit claim code.';
      lookupError.classList.remove('hidden');
      resultEl.classList.add('hidden');
      deskActiveClaimKey = null;
      return;
    }

    const state = loadState();
    const matchEntry = Object.entries(state.claims).find(
      ([, claim]) => claim && claim.claimCode === code
    );

    if (!matchEntry) {
      lookupError.textContent = `No verified claim found for code ${code}.`;
      lookupError.classList.remove('hidden');
      resultEl.classList.add('hidden');
      deskActiveClaimKey = null;
      return;
    }

    deskActiveClaimKey = matchEntry[0];
    renderDeskClaimResult(deskActiveClaimKey);
  });

  document.getElementById('desk-mark-returned-btn').addEventListener('click', () => {
    if (!deskActiveClaimKey) return;
    const state = loadState();
    const claim = state.claims[deskActiveClaimKey];
    if (!claim) return;

    const foundItem = state.foundItems.find((i) => i.id === claim.foundId);
    const lostItem = state.lostItems.find((i) => i.id === claim.lostId);
    if (!foundItem) return;

    const nowIso = new Date().toISOString();
    foundItem.returned = true;
    foundItem.returnedAt = nowIso;
    if (lostItem) {
      lostItem.returned = true;
      lostItem.returnedAt = nowIso;
    }
    claim.status = 'returned';
    claim.returnedAt = nowIso;

    saveState(state);
    updateHomeStats();
    renderDeskManualList();
    renderDeskClaimResult(deskActiveClaimKey);
    showToast('Both lost and found reports marked as returned.');
  });

  // Visual helper: copy 6-digit claim code
  const copyClaimBtn = document.getElementById('btn-copy-claim-code');
  let copyBtnTimer = null;
  if (copyClaimBtn) {
    copyClaimBtn.addEventListener('click', async () => {
      const code = (document.getElementById('verify-claim-code').textContent || '').trim();
      if (!code || code === '------') return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(code);
        } else {
          const temp = document.createElement('textarea');
          temp.value = code;
          temp.setAttribute('readonly', '');
          temp.style.position = 'fixed';
          temp.style.opacity = '0';
          document.body.appendChild(temp);
          temp.select();
          document.execCommand('copy');
          document.body.removeChild(temp);
        }
        copyClaimBtn.textContent = 'Copied!';
        clearTimeout(copyBtnTimer);
        copyBtnTimer = setTimeout(() => {
          copyClaimBtn.textContent = 'Copy code';
        }, 1600);
        showToast('Claim code copied.');
      } catch {
        showToast('Could not copy code.');
      }
    });
  }

  // Initial boot (restore Matches/Verify session if refreshed)
  function boot() {
    const state = loadState();
    updateHomeStats();
    const session = state.uiSession;
    if (!session || !session.lostId) return;

    const lostItem = state.lostItems.find((item) => item.id === session.lostId && !item.returned);
    if (!lostItem) return;

    if (session.view === 'verify' && session.verifyTarget && session.verifyTarget.foundId) {
      const foundItem = state.foundItems.find(
        (f) => f.id === session.verifyTarget.foundId && !f.returned
      );
      if (foundItem) {
        renderVerifyState(
          session.lostId,
          session.verifyTarget.foundId,
          session.verifyTarget.rank || 1,
          session.verifyTarget.score || 0
        );
        showView('verify', { persistSession: false });
        return;
      }
    }

    if (session.view === 'matches' && session.matchResult) {
      renderMatchesView(lostItem, session.matchResult, { persistSession: false });
    }
  }

  boot();
})();
