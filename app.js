(() => {
  'use strict';

  const STUDIO_EMAIL = 'vikasakshat1977@gmail.com';
  const ALLOWED_SERVICES = new Set([
    'Website Development',
    'Business Websites',
    'E-commerce Websites',
    'Landing Page Design',
    'UI/UX Design',
    'Website Redesign',
  ]);

  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  const progressFill = document.getElementById('progressFill');

  const pad3 = (n) => String(n).padStart(3, '0');
  const clipDefs = [
    { dir: 'frames/seq_hands', startFrame: 12, endFrame: 120, overlapPrev: 0 },
    { dir: 'frames/seq_cosmic', startFrame: 1, endFrame: 120, overlapPrev: 12 },
    { dir: 'frames/seq_universe', startFrame: 1, endFrame: 240, overlapPrev: 12 },
  ];

  const urls = [];
  const clips = [];
  let cursorStart = 0;

  for (const def of clipDefs) {
    const startTimeline = Math.max(0, cursorStart - def.overlapPrev);
    const baseIndex = urls.length;
    const count = def.endFrame - def.startFrame + 1;
    for (let i = def.startFrame; i <= def.endFrame; i++) {
      urls.push(`${def.dir}/ezgif-frame-${pad3(i)}.jpg`);
    }
    clips.push({
      baseIndex,
      count,
      start: startTimeline,
      end: startTimeline + count - 1,
      overlapPrev: def.overlapPrev,
    });
    cursorStart = startTimeline + count;
  }

  const totalTimeline = cursorStart - 1;
  const totalFrames = urls.length;
  const blobs = new Array(totalFrames);
  const fetching = new Uint8Array(totalFrames);
  const bitmaps = new Array(totalFrames);
  const decoding = new Uint8Array(totalFrames);

  const KEYFRAME_STEP = 12;
  const WINDOW_BEHIND = 35;
  const WINDOW_AHEAD = 55;
  const EVICT_DIST = 95;

  const paceWeights = [
    { center: 98, width: 28, amp: 0.9 },
    { center: 195, width: 42, amp: 0.55 },
    { center: 340, width: 48, amp: 0.55 },
  ];
  const cumScroll = new Float64Array(totalTimeline + 1);
  for (let i = 1; i <= totalTimeline; i++) {
    const mid = i - 0.5;
    let w = 1;
    for (const p of paceWeights) {
      const d = (mid - p.center) / p.width;
      w += p.amp * Math.exp(-d * d);
    }
    cumScroll[i] = cumScroll[i - 1] + w;
  }
  const totalWeight = cumScroll[totalTimeline];

  function progressToTimeline(progress) {
    const targetW = progress * totalWeight;
    let lo = 0;
    let hi = totalTimeline;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (cumScroll[mid] <= targetW) lo = mid;
      else hi = mid;
    }
    const span = cumScroll[hi] - cumScroll[lo];
    const frac = span > 0 ? (targetW - cumScroll[lo]) / span : 0;
    return lo + frac;
  }

  const beats = [
    { el: document.getElementById('beat0'), start: -0.05, inEnd: 0.02, outStart: 0.16, end: 0.25 },
    { el: document.getElementById('beat1'), start: 0.23, inEnd: 0.31, outStart: 0.49, end: 0.57 },
    { el: document.getElementById('beat2'), start: 0.55, inEnd: 0.63, outStart: 0.77, end: 0.85 },
    { el: document.getElementById('beat3'), start: 0.83, inEnd: 0.91, outStart: 1.05, end: 1.15 },
  ];

  function smoothstep(edge0, edge1, x) {
    const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
    return t * t * (3 - 2 * t);
  }

  function updateBeats(progress) {
    progressFill.style.transform = `scaleY(${Math.max(0.02, progress)})`;
    for (const b of beats) {
      let opacity = 0;
      if (progress >= b.start && progress <= b.end) {
        const fadeIn = smoothstep(b.start, b.inEnd, progress);
        const fadeOut = 1 - smoothstep(b.outStart, b.end, progress);
        opacity = fadeIn * fadeOut;
      }
      if (opacity > 0.005) {
        const mid = (b.inEnd + b.outStart) * 0.5;
        const shift = (progress - mid) * -28;
        b.el.style.visibility = 'visible';
        b.el.style.opacity = opacity.toFixed(3);
        b.el.style.transform = `translate3d(0, ${shift.toFixed(1)}px, 0)`;
      } else {
        b.el.style.visibility = 'hidden';
        b.el.style.opacity = '0';
      }
    }
  }

  let width = 0;
  let height = 0;
  let dpr = 1;

  let targetProgress = 0;
  let currentProgress = 0;
  let targetPos = 0;
  let currentPos = 0;
  let lastDrawn = -1;
  let needsRedraw = true;
  let lastTime = performance.now();

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    dpr = width < 1280 ? Math.min(window.devicePixelRatio || 1, 1.5) : 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    needsRedraw = true;
  }

  function timelineToApproxFrame(pos) {
    for (let i = clips.length - 1; i >= 0; i--) {
      const c = clips[i];
      if (pos >= c.start && pos <= c.end) {
        return c.baseIndex + Math.round(pos - c.start);
      }
    }
    return 0;
  }

  function findNearestDecoded(clip, localIdx) {
    const absIdx = clip.baseIndex + localIdx;
    if (bitmaps[absIdx]) return absIdx;
    for (let offset = 1; offset < clip.count; offset++) {
      const prev = localIdx - offset;
      if (prev >= 0 && bitmaps[clip.baseIndex + prev]) return clip.baseIndex + prev;
      const next = localIdx + offset;
      if (next < clip.count && bitmaps[clip.baseIndex + next]) return clip.baseIndex + next;
    }
    return -1;
  }

  function drawBitmapCover(bmp, alpha) {
    const iw = bmp.width || 1280;
    const ih = bmp.height || 720;
    const scale = Math.max(width / iw, height / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = (width - dw) * 0.5;
    const dy = (height - dh) * 0.5;

    ctx.globalAlpha = alpha;
    ctx.drawImage(bmp, dx, dy, dw, dh);
  }

  function drawClipAt(clip, localPos, clipAlpha) {
    const clamped = Math.max(0, Math.min(clip.count - 1, localPos));
    const idxA = Math.floor(clamped);
    const idxB = Math.min(clip.count - 1, idxA + 1);
    const frac = clamped - idxA;

    const realA = findNearestDecoded(clip, idxA);
    if (realA === -1) return;

    drawBitmapCover(bitmaps[realA], clipAlpha);

    if (idxB !== idxA && frac > 0.001 && bitmaps[clip.baseIndex + idxB]) {
      drawBitmapCover(bitmaps[clip.baseIndex + idxB], clipAlpha * frac);
    }
  }

  function renderFrame(pos) {
    const clamped = Math.max(0, Math.min(totalTimeline, pos));

    ctx.globalAlpha = 1;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, width, height);

    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];
      if (clamped < clip.start || clamped > clip.end) continue;

      const localPos = clamped - clip.start;
      let alpha = 1;
      if (clip.overlapPrev > 0 && localPos < clip.overlapPrev) {
        alpha = localPos / clip.overlapPrev;
      }
      drawClipAt(clip, localPos, alpha);
    }

    ctx.globalAlpha = 1;
  }

  let activeDecodes = 0;
  const MAX_DECODES = 4;

  function decodeFrame(idx) {
    if (!blobs[idx] || bitmaps[idx] || decoding[idx]) return;
    decoding[idx] = 1;
    activeDecodes++;
    createImageBitmap(blobs[idx]).then((bmp) => {
      decoding[idx] = 0;
      activeDecodes--;
      const dist = Math.abs(idx - timelineToApproxFrame(currentPos));
      if (dist > EVICT_DIST && idx % KEYFRAME_STEP !== 0) {
        bmp.close();
      } else {
        bitmaps[idx] = bmp;
        if (dist <= 3 || lastDrawn === -1) {
          needsRedraw = true;
        }
      }
      pumpDecodes();
    }).catch(() => {
      decoding[idx] = 0;
      activeDecodes--;
      pumpDecodes();
    });
  }

  function pumpDecodes() {
    const center = timelineToApproxFrame(currentPos);

    for (let i = 0; i < totalFrames; i++) {
      if (bitmaps[i] && i % KEYFRAME_STEP !== 0 && Math.abs(i - center) > EVICT_DIST) {
        bitmaps[i].close();
        bitmaps[i] = null;
      }
    }

    if (activeDecodes >= MAX_DECODES) return;

    const minIdx = Math.max(0, center - WINDOW_BEHIND);
    const maxIdx = Math.min(totalFrames - 1, center + WINDOW_AHEAD);

    for (let d = 0; d <= Math.max(WINDOW_BEHIND, WINDOW_AHEAD) && activeDecodes < MAX_DECODES; d++) {
      const right = center + d;
      if (right <= maxIdx && blobs[right] && !bitmaps[right] && !decoding[right]) {
        decodeFrame(right);
      }
      if (d > 0 && activeDecodes < MAX_DECODES) {
        const left = center - d;
        if (left >= minIdx && blobs[left] && !bitmaps[left] && !decoding[left]) {
          decodeFrame(left);
        }
      }
    }

    for (let i = 0; i < totalFrames && activeDecodes < MAX_DECODES; i += KEYFRAME_STEP) {
      if (blobs[i] && !bitmaps[i] && !decoding[i]) {
        decodeFrame(i);
      }
    }
  }

  function pickNextFetchIndex() {
    const center = timelineToApproxFrame(targetPos);
    for (let d = 0; d <= 45; d++) {
      const r = center + d;
      if (r < totalFrames && !blobs[r] && !fetching[r]) return r;
      const l = center - d;
      if (l >= 0 && !blobs[l] && !fetching[l]) return l;
    }
    for (let i = 0; i < totalFrames; i += KEYFRAME_STEP) {
      if (!blobs[i] && !fetching[i]) return i;
    }
    for (let i = 0; i < totalFrames; i++) {
      if (!blobs[i] && !fetching[i]) return i;
    }
    return -1;
  }

  function startFetching() {
    const concurrency = 8;
    function worker() {
      const idx = pickNextFetchIndex();
      if (idx === -1) return;
      fetching[idx] = 1;
      fetch(urls[idx])
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => {
          if (blob) {
            blobs[idx] = blob;
            pumpDecodes();
          }
        })
        .catch(() => {})
        .finally(worker);
    }
    for (let c = 0; c < concurrency; c++) {
      worker();
    }
  }

  function updateTargetFromScroll() {
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    targetProgress = maxScroll > 0 ? Math.max(0, Math.min(1, window.scrollY / maxScroll)) : 0;
    targetPos = progressToTimeline(targetProgress);
  }

  function tick(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;

    const ease = 1 - Math.exp(-9.5 * dt);
    const prev = currentPos;
    currentProgress += (targetProgress - currentProgress) * ease;
    currentPos += (targetPos - currentPos) * ease;

    if (Math.abs(targetPos - currentPos) < 0.001) {
      currentPos = targetPos;
      currentProgress = targetProgress;
    }

    if (Math.abs(currentPos - prev) > 0.01) {
      pumpDecodes();
    }

    if (needsRedraw || Math.abs(currentPos - lastDrawn) > 0.0005) {
      renderFrame(currentPos);
      updateBeats(currentProgress);
      lastDrawn = currentPos;
      needsRedraw = false;
    }

    requestAnimationFrame(tick);
  }

  function init() {
    const startIdx = timelineToApproxFrame(currentPos);
    fetching[startIdx] = 1;
    fetch(urls[startIdx])
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (blob) {
          blobs[startIdx] = blob;
          pumpDecodes();
        }
        startFetching();
      })
      .catch(startFetching);
  }

  function scrollToProgress(p) {
    const clamped = Math.max(0, Math.min(1, p));
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo({ top: Math.round(clamped * maxScroll), behavior: 'smooth' });
  }

  document.querySelectorAll('[data-scroll]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      scrollToProgress(parseFloat(el.getAttribute('data-scroll')) || 0);
    });
  });

  let selectedScope = 'Website Development';
  const pills = document.querySelectorAll('#scopePills .pill');

  function selectScope(scopeName) {
    if (!ALLOWED_SERVICES.has(scopeName)) return;
    selectedScope = scopeName;
    pills.forEach((b) => {
      b.classList.toggle('active', b.getAttribute('data-scope') === scopeName);
    });
  }

  pills.forEach((btn) => {
    btn.addEventListener('click', () => {
      selectScope(btn.getAttribute('data-scope'));
    });
  });

  document.querySelectorAll('.service-card[data-service]').forEach((card) => {
    card.addEventListener('click', () => {
      selectScope(card.getAttribute('data-service'));
      scrollToProgress(1);
    });
  });

  function stripControlChars(str) {
    return String(str || '').replace(/[\r\n\t\x00-\x1F\x7F]/g, ' ').trim();
  }

  function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 150;
  }

  const inquiryForm = document.getElementById('inquiryForm');
  const formStatus = document.getElementById('formStatus');
  const submitBtn = document.getElementById('submitBtn');
  let lastSubmitAt = 0;

  inquiryForm.addEventListener('submit', async (e) => {
    e.preventDefault();

    const now = Date.now();
    if (now - lastSubmitAt < 5000) return;

    const honeypot = document.getElementById('companyTrap').value.trim();
    if (honeypot) return;

    const name = stripControlChars(document.getElementById('clientName').value).slice(0, 100);
    const email = stripControlChars(document.getElementById('clientEmail').value).slice(0, 150);
    const message = String(document.getElementById('clientBrief').value || '')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
      .trim()
      .slice(0, 2000);

    if (!name || !isValidEmail(email) || !message) {
      return;
    }

    lastSubmitAt = now;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending...';

    const payload = {
      name,
      email,
      service: selectedScope,
      message,
      _honey: '',
      _subject: `New Astrino Inquiry (${selectedScope}) from ${name}`,
      _replyto: email,
      _captcha: 'false',
      submittedAt: new Date().toISOString(),
    };

    fetch('/api/inquiry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});

    let emailDelivered = false;
    try {
      const res = await fetch(`https://formsubmit.co/ajax/${STUDIO_EMAIL}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        emailDelivered = data.success === 'true' || data.success === true || res.status === 200;
      }
    } catch {
      emailDelivered = false;
    }

    const mailtoSubject = encodeURIComponent(`New Astrino Inquiry — ${selectedScope}`);
    const mailtoBody = encodeURIComponent(
      `Name: ${name}\nEmail: ${email}\nService: ${selectedScope}\n\nProject Note:\n${message}`
    );
    const mailtoHref = `mailto:${STUDIO_EMAIL}?subject=${mailtoSubject}&body=${mailtoBody}`;

    inquiryForm.classList.add('is-hidden');
    formStatus.classList.add('is-visible');
    formStatus.textContent = '';

    const textNode = document.createElement('div');
    if (emailDelivered) {
      textNode.textContent = `Sent! Thank you, ${name}. Your ${selectedScope} inquiry has been forwarded to ${STUDIO_EMAIL} (on the very first submission, check your Gmail to confirm FormSubmit activation).`;
    } else {
      textNode.textContent = `Saved locally, ${name}. Could not reach the email relay directly — click below to send straight from your Gmail / mail app to ${STUDIO_EMAIL}.`;
    }
    formStatus.appendChild(textNode);

    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'form-status-actions';

    const mailLink = document.createElement('a');
    mailLink.href = mailtoHref;
    mailLink.rel = 'noopener noreferrer';
    mailLink.className = 'btn-primary';
    mailLink.textContent = emailDelivered ? 'Also Open in Gmail / Mail App' : 'Send via Gmail / Mail App';
    actionsDiv.appendChild(mailLink);

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn-ghost';
    resetBtn.textContent = 'Send Another';
    resetBtn.addEventListener('click', () => {
      inquiryForm.reset();
      submitBtn.disabled = false;
      submitBtn.textContent = 'Send Message';
      formStatus.classList.remove('is-visible');
      inquiryForm.classList.remove('is-hidden');
    });
    actionsDiv.appendChild(resetBtn);

    formStatus.appendChild(actionsDiv);
  });

  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener('scroll', updateTargetFromScroll, { passive: true });
  window.addEventListener('load', init, { once: true });

  resize();
  updateTargetFromScroll();
  currentProgress = targetProgress;
  currentPos = targetPos;
  updateBeats(currentProgress);
  requestAnimationFrame(tick);
})();
