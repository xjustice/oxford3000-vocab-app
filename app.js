(() => {
  "use strict";

  const STORAGE_PROGRESS = "ox3000_progress_v1";
  const STORAGE_SETTINGS = "ox3000_settings_v1";
  const STORAGE_MATCH_BEST = "ox3000_match_best_v1";

  const CEFR_RANK = { A1: 1, A2: 2, B1: 3, B2: 4, C1: 5 };
  const DAY_SIZE = 30;
  const LIST_PAGE_SIZE = 50;

  const DEFAULT_SETTINGS = {
    theme: window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    studyCefr: "ALL",
    studyStatus: "ALL",
    studyDay: "ALL",
    studyOrder: "cefr",
    maskMode: "none",       // none | hide-ko | hide-en
    listenMode: "en-ko",    // en-ko | ko-en | en-only | ko-only
    baseSpeed: 1.0,
    gapSec: 1.0,
    autoSpeed: false,
    autoSpeedMode: "adaptive", // adaptive | ramp
    repeatCount: 1,
    autoReveal: true,
    loopDeck: true,
    enAccent: "en-US",      // en-US | en-GB
    enVolume: 1.0,          // 0.3 ~ 1.0
    koVolume: 0.85,         // 0.2 ~ 1.0
    enVoiceURI: "",
    koVoiceURI: "",
  };

  // ==================== State ====================
  let allWords = [];
  let wordsById = new Map();
  let progress = loadJSON(STORAGE_PROGRESS, {});
  let settings = { ...DEFAULT_SETTINGS, ...loadJSON(STORAGE_SETTINGS, {}) };

  let studyDeck = [];
  let currentIdx = 0;
  let cardRevealed = false;
  let extraOpen = false;
  let shuffleSeed = 1;

  // Audio & Auto-play state (100% Web Speech API — zero copyrighted MP3s, zero iOS audio ducking)
  let isAutoPlaying = false;
  let playRunId = 0;
  let autoSessionSteps = 0;
  let sleepTimer = null;
  let availableVoices = [];
  let iosSpeechUnlocked = false;
  let wakeLockSentinel = null;

  function unlockIOSAudio() {
    if (iosSpeechUnlocked) return;
    iosSpeechUnlocked = true;
    if ("speechSynthesis" in window) {
      try {
        const u = new SpeechSynthesisUtterance(" ");
        u.volume = 0;
        u.rate = 2.0;
        window.speechSynthesis.speak(u);
      } catch {}
    }
  }

  async function requestWakeLock() {
    if (!("wakeLock" in navigator) || wakeLockSentinel) return;
    try {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => {
        wakeLockSentinel = null;
      });
    } catch {}
  }

  function releaseWakeLock() {
    if (!wakeLockSentinel) return;
    try {
      wakeLockSentinel.release();
    } catch {}
    wakeLockSentinel = null;
  }

  // List state
  let listPage = 1;
  let listMaskMode = "none";

  // Game states
  let currentGameTab = "quiz";
  let quizState = {
    subMode: "en-to-ko",
    questions: [],
    idx: 0,
    score: 0,
    streak: 0,
    missed: [],
    locked: false,
  };
  let matchState = {
    cards: [],
    selected: [],
    matchedPairs: 0,
    totalPairs: 6,
    moves: 0,
    startTime: null,
    timerId: null,
    locked: false,
  };
  let spellState = {
    pool: [],
    current: null,
    hintChars: 1,
    correct: 0,
    wrong: 0,
    streak: 0,
    answered: false,
  };

  // ==================== Helpers ====================
  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveProgress() {
    localStorage.setItem(STORAGE_PROGRESS, JSON.stringify(progress));
  }

  function saveSettings() {
    localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(settings));
  }

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function getProgress(wordId) {
    return progress[wordId] || { status: null, correct: 0, wrong: 0 };
  }

  function setWordStatus(wordId, status, incrementCounter = true) {
    const prev = getProgress(wordId);
    if (!status) {
      delete progress[wordId];
    } else {
      progress[wordId] = {
        status,
        correct: prev.correct + (incrementCounter && status === "known" ? 1 : 0),
        wrong: prev.wrong + (incrementCounter && status === "unknown" ? 1 : 0),
        updatedAt: Date.now(),
      };
    }
    saveProgress();
    updateGlobalStats();
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2300);
  }

  function cleanKoreanForTTS(ko) {
    return (ko || "")
      .replace(/~/g, "")
      .replace(/\([^)]*\)/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  // ==================== Theme ====================
  function applyTheme() {
    document.documentElement.setAttribute("data-theme", settings.theme);
    const btn = document.getElementById("btnTheme");
    btn.textContent = settings.theme === "dark" ? "☀️" : "🌙";
    btn.title = settings.theme === "dark" ? "라이트모드 전환" : "다크모드 전환";
  }

  // ==================== Voices & Audio Engine ====================
  function loadVoices() {
    if (!("speechSynthesis" in window)) return;
    availableVoices = window.speechSynthesis.getVoices() || [];
    populateVoiceSelects();
  }

  function populateVoiceSelects() {
    const enSel = document.getElementById("enVoiceSelect");
    const koSel = document.getElementById("koVoiceSelect");
    if (!enSel || !koSel) return;

    const enVoices = availableVoices.filter((v) => v.lang.toLowerCase().startsWith("en"));
    const koVoices = availableVoices.filter((v) => v.lang.toLowerCase().startsWith("ko"));

    enSel.innerHTML = `<option value="">자동 선택 (en-US 우선)</option>` +
      enVoices.map((v) => `<option value="${escapeAttr(v.voiceURI)}">${escapeHtml(v.name)} (${v.lang})</option>`).join("");
    koSel.innerHTML = `<option value="">자동 선택 (한국어 우선)</option>` +
      koVoices.map((v) => `<option value="${escapeAttr(v.voiceURI)}">${escapeHtml(v.name)} (${v.lang})</option>`).join("");

    enSel.value = settings.enVoiceURI || "";
    koSel.value = settings.koVoiceURI || "";
  }

  function pickVoice(langCode, savedURI) {
    if (!availableVoices.length && "speechSynthesis" in window) {
      availableVoices = window.speechSynthesis.getVoices() || [];
    }
    if (savedURI) {
      const exact = availableVoices.find((v) => v.voiceURI === savedURI);
      if (exact) return exact;
    }
    const lower = langCode.toLowerCase();
    const prefix = lower.slice(0, 2);
    const matches = availableVoices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    if (!matches.length) return null;
    if (prefix === "ko") {
      return (
        matches.find((v) => /yuna|sora|google/i.test(v.name)) ||
        matches.find((v) => v.default) ||
        matches[0]
      );
    }
    if (lower === "en-gb") {
      return (
        matches.find((v) => /en[-_]gb/i.test(v.lang) && /daniel|serena|kate|martha|google uk/i.test(v.name)) ||
        matches.find((v) => /en[-_]gb/i.test(v.lang)) ||
        matches[0]
      );
    }
    return (
      matches.find((v) => /en[-_]us/i.test(v.lang) && /samantha|ava|nicky|alex|google us|allison/i.test(v.name)) ||
      matches.find((v) => /en[-_]us/i.test(v.lang)) ||
      matches[0]
    );
  }

  function stopAllAudio(keepAutoFlag = false) {
    playRunId++;
    if (!keepAutoFlag) {
      isAutoPlaying = false;
      releaseWakeLock();
      updateAutoPlayUI();
    }
    if (sleepTimer) {
      clearTimeout(sleepTimer);
      sleepTimer = null;
    }
    if ("speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {}
    }
    setSpeakingFace(null);
  }

  function sleepCancellable(ms, runId) {
    return new Promise((resolve) => {
      if (runId !== playRunId) return resolve(false);
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        resolve(runId === playRunId);
      }, ms);
    });
  }

  function speakTTS(text, lang, rate, runId) {
    return new Promise((resolve) => {
      if (!text || runId !== playRunId || !("speechSynthesis" in window)) {
        return resolve();
      }
      try {
        window.speechSynthesis.cancel();
      } catch {}

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        resolve();
      };

      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang;
      utter.rate = clamp(rate, 0.5, 2.0);
      utter.volume = lang.startsWith("ko")
        ? clamp(Number(settings.koVolume) || 0.85, 0.2, 1.0)
        : clamp(Number(settings.enVolume) || 1.0, 0.3, 1.0);
      const voice = pickVoice(lang, lang.startsWith("ko") ? settings.koVoiceURI : settings.enVoiceURI);
      if (voice) utter.voice = voice;

      utter.onend = done;
      utter.onerror = done;

      const estMs = Math.max(4000, Math.min(14000, (text.length * 420) / Math.max(0.5, rate)));
      const guard = setTimeout(done, estMs);

      try {
        window.speechSynthesis.speak(utter);
      } catch {
        done();
      }
    });
  }

  async function playEnglishWord(wordObj, rate, runId) {
    if (!wordObj || runId !== playRunId) return;
    await speakTTS(wordObj.word, settings.enAccent || "en-US", rate, runId);
  }

  async function playKoreanWord(wordObj, rate, runId) {
    if (!wordObj || runId !== playRunId) return;
    const text = cleanKoreanForTTS(wordObj.ko);
    await speakTTS(text || wordObj.ko, "ko-KR", rate, runId);
  }

  function setSpeakingFace(which) {
    const en = document.getElementById("faceEn");
    const ko = document.getElementById("faceKo");
    if (!en || !ko) return;
    en.classList.toggle("speaking", which === "en");
    ko.classList.toggle("speaking", which === "ko");
  }

  // ==================== Speed & Auto-Speed ====================
  function computeEffectiveSpeed(wordObj, stepIndex = autoSessionSteps) {
    const base = clamp(Number(settings.baseSpeed) || 1.0, 0.5, 2.0);
    const baseGap = clamp(Number(settings.gapSec) || 1.0, 0.3, 4.0);

    if (!settings.autoSpeed) {
      return {
        rate: base,
        gapMs: Math.round(baseGap * 1000),
        badge: `${base.toFixed(2)}x`,
        banner: `자동 속도 꺼짐 · 수동 설정(${base.toFixed(2)}x) 사용 중`,
        active: false,
      };
    }

    if (settings.autoSpeedMode === "adaptive") {
      const p = wordObj ? getProgress(wordObj.id) : { status: null, correct: 0, wrong: 0 };
      if (p.status === "unknown" || (p.wrong > p.correct && p.wrong > 0)) {
        const rate = clamp(base * 0.78, 0.55, 1.8);
        return {
          rate,
          gapMs: Math.round(clamp(baseGap * 1.35, 0.4, 4.5) * 1000),
          badge: `🤖 ${rate.toFixed(2)}x 천천히`,
          banner: `적응형 자동속도 · 안맞춤 단어 → ${rate.toFixed(2)}x (천천히 집중)`,
          active: true,
        };
      }
      if (p.status === "known") {
        const rate = clamp(base * 1.30, 0.7, 2.0);
        return {
          rate,
          gapMs: Math.round(clamp(baseGap * 0.72, 0.3, 3.5) * 1000),
          badge: `🤖 ${rate.toFixed(2)}x 빠르게`,
          banner: `적응형 자동속도 · 맞춤 단어 → ${rate.toFixed(2)}x (빠르게 복습)`,
          active: true,
        };
      }
      return {
        rate: base,
        gapMs: Math.round(baseGap * 1000),
        badge: `🤖 ${base.toFixed(2)}x 기본`,
        banner: `적응형 자동속도 · 미체크 단어 → ${base.toFixed(2)}x (기본 속도)`,
        active: true,
      };
    }

    // Ramp mode: progressively increases every 5 words played
    const stages = [0.80, 0.95, 1.10, 1.25, 1.45];
    const stageIdx = Math.min(stages.length - 1, Math.floor(stepIndex / 5));
    const mult = stages[stageIdx];
    const rate = clamp(base * mult, 0.55, 2.0);
    const gapMs = Math.round(clamp(baseGap / mult, 0.3, 4.0) * 1000);
    return {
      rate,
      gapMs,
      badge: `🚀 ${rate.toFixed(2)}x (${stageIdx + 1}/${stages.length}단계)`,
      banner: `점진적 가속 · ${stageIdx + 1}단계 (${rate.toFixed(2)}x · ${stepIndex + 1}번째 단어)`,
      active: true,
    };
  }

  function updateSpeedUI() {
    const wordObj = studyDeck[currentIdx];
    const eff = computeEffectiveSpeed(wordObj, autoSessionSteps);

    document.getElementById("baseSpeedVal").textContent = `${Number(settings.baseSpeed).toFixed(2)}x`;
    document.getElementById("gapVal").textContent = `${Number(settings.gapSec).toFixed(1)}초`;
    document.getElementById("speedReadout").textContent = `${eff.rate.toFixed(2)}x`;
    document.getElementById("liveSpeedBadge").textContent = eff.badge;

    const banner = document.getElementById("autoSpeedBanner");
    banner.textContent = eff.banner;
    banner.classList.toggle("active", eff.active);

    document.getElementById("autoSpeedOptions").classList.toggle("disabled", !settings.autoSpeed);

    document.querySelectorAll("#speedPresets .preset-btn").forEach((btn) => {
      btn.classList.toggle("active", Math.abs(parseFloat(btn.dataset.speed) - Number(settings.baseSpeed)) < 0.01);
    });
  }

  // ==================== Auto-Play Controller ====================
  function updateAutoPlayUI() {
    const btn = document.getElementById("btnAutoPlay");
    const pill = document.getElementById("autoPlayStatusPill");
    const card = document.getElementById("flashcard");
    if (isAutoPlaying) {
      btn.textContent = "⏸ 자동 듣기 일시정지";
      btn.classList.add("playing");
      pill.textContent = "재생 중";
      pill.classList.add("playing");
      card.classList.add("is-playing");
    } else {
      btn.textContent = "▶ 자동 듣기 시작";
      btn.classList.remove("playing");
      pill.textContent = "대기 중";
      pill.classList.remove("playing");
      card.classList.remove("is-playing");
    }
  }

  async function playCurrentCardSequence(runId, autoRevealDuringPlay = false) {
    const wordObj = studyDeck[currentIdx];
    if (!wordObj || runId !== playRunId) return false;

    const eff = computeEffectiveSpeed(wordObj, autoSessionSteps);
    updateSpeedUI();

    const repeats = clamp(parseInt(settings.repeatCount, 10) || 1, 1, 3);
    const mode = settings.listenMode;
    const midPause = Math.max(260, Math.round(eff.gapMs * 0.45));

    for (let r = 0; r < repeats; r++) {
      if (runId !== playRunId) return false;

      if (mode === "en-ko") {
        setSpeakingFace("en");
        await playEnglishWord(wordObj, eff.rate, runId);
        if (runId !== playRunId) return false;
        setSpeakingFace(null);

        if (!(await sleepCancellable(midPause, runId))) return false;

        if (autoRevealDuringPlay && settings.autoReveal && settings.maskMode === "hide-ko") {
          cardRevealed = true;
          applyCardMask();
        }
        setSpeakingFace("ko");
        await playKoreanWord(wordObj, eff.rate, runId);
        if (runId !== playRunId) return false;
        setSpeakingFace(null);
      } else if (mode === "ko-en") {
        setSpeakingFace("ko");
        await playKoreanWord(wordObj, eff.rate, runId);
        if (runId !== playRunId) return false;
        setSpeakingFace(null);

        if (!(await sleepCancellable(midPause, runId))) return false;

        if (autoRevealDuringPlay && settings.autoReveal && settings.maskMode === "hide-en") {
          cardRevealed = true;
          applyCardMask();
        }
        setSpeakingFace("en");
        await playEnglishWord(wordObj, eff.rate, runId);
        if (runId !== playRunId) return false;
        setSpeakingFace(null);
      } else if (mode === "en-only") {
        setSpeakingFace("en");
        await playEnglishWord(wordObj, eff.rate, runId);
        if (runId !== playRunId) return false;
        setSpeakingFace(null);
      } else if (mode === "ko-only") {
        setSpeakingFace("ko");
        await playKoreanWord(wordObj, eff.rate, runId);
        if (runId !== playRunId) return false;
        setSpeakingFace(null);
      }

      if (r < repeats - 1) {
        if (!(await sleepCancellable(Math.max(220, Math.round(eff.gapMs * 0.4)), runId))) return false;
      }
    }

    return runId === playRunId;
  }

  async function startAutoPlay() {
    if (!studyDeck.length) {
      showToast("표시할 단어가 없습니다. 필터를 변경해 주세요.");
      return;
    }
    unlockIOSAudio();
    requestWakeLock();
    stopAllAudio(true);
    isAutoPlaying = true;
    autoSessionSteps = 0;
    const myRun = ++playRunId;
    updateAutoPlayUI();

    while (isAutoPlaying && myRun === playRunId) {
      const ok = await playCurrentCardSequence(myRun, true);
      if (!ok || !isAutoPlaying || myRun !== playRunId) break;

      const eff = computeEffectiveSpeed(studyDeck[currentIdx], autoSessionSteps);
      if (!(await sleepCancellable(eff.gapMs, myRun))) break;

      autoSessionSteps++;

      if (currentIdx + 1 < studyDeck.length) {
        currentIdx++;
        cardRevealed = false;
        renderStudyCard();
      } else if (settings.loopDeck) {
        currentIdx = 0;
        cardRevealed = false;
        renderStudyCard();
      } else {
        stopAllAudio(false);
        showToast("현재 단어 목록 자동 듣기를 모두 완료했습니다!");
        break;
      }
    }
  }

  function toggleAutoPlay() {
    if (isAutoPlaying) {
      stopAllAudio(false);
    } else {
      startAutoPlay();
    }
  }

  async function playSingleWordNow(onlySide = null) {
    const wordObj = studyDeck[currentIdx];
    if (!wordObj) return;
    unlockIOSAudio();
    stopAllAudio(false);
    const myRun = ++playRunId;
    const eff = computeEffectiveSpeed(wordObj, autoSessionSteps);

    if (onlySide === "en") {
      setSpeakingFace("en");
      await playEnglishWord(wordObj, eff.rate, myRun);
      setSpeakingFace(null);
    } else if (onlySide === "ko") {
      setSpeakingFace("ko");
      await playKoreanWord(wordObj, eff.rate, myRun);
      setSpeakingFace(null);
    } else if (onlySide === "def" && wordObj.enDef) {
      await speakTTS(wordObj.enDef, settings.enAccent || "en-US", eff.rate, myRun);
    } else {
      await playCurrentCardSequence(myRun, false);
    }
  }

  // ==================== Deck Building & Rendering ====================
  function getBaseFilteredWords(cefr, statusFilter) {
    return allWords.filter((w) => {
      if (cefr !== "ALL" && w.cefr !== cefr) return false;
      const st = getProgress(w.id).status;
      if (statusFilter === "known" && st !== "known") return false;
      if (statusFilter === "unknown" && st !== "unknown") return false;
      if (statusFilter === "unseen" && st !== null) return false;
      return true;
    });
  }

  function populateDaySelect(baseCount) {
    const sel = document.getElementById("studyDayFilter");
    const totalDays = Math.ceil(baseCount / DAY_SIZE);
    const prev = settings.studyDay;
    let html = `<option value="ALL">묶음: 전체 (${baseCount}개)</option>`;
    for (let d = 1; d <= totalDays; d++) {
      const start = (d - 1) * DAY_SIZE + 1;
      const end = Math.min(d * DAY_SIZE, baseCount);
      html += `<option value="${d}">Day ${d} (${start}~${end})</option>`;
    }
    sel.innerHTML = html;
    if (prev !== "ALL" && Number(prev) <= totalDays) {
      sel.value = prev;
    } else {
      sel.value = "ALL";
      settings.studyDay = "ALL";
    }
  }

  function rebuildStudyDeck(keepWordId = null) {
    let base = getBaseFilteredWords(settings.studyCefr, settings.studyStatus);
    populateDaySelect(base.length);

    if (settings.studyDay !== "ALL") {
      const dayNum = parseInt(settings.studyDay, 10);
      const start = (dayNum - 1) * DAY_SIZE;
      base = base.slice(start, start + DAY_SIZE);
    }

    if (settings.studyOrder === "alpha") {
      base.sort((a, b) => a.word.localeCompare(b.word));
    } else if (settings.studyOrder === "cefr") {
      base.sort((a, b) => (CEFR_RANK[a.cefr] - CEFR_RANK[b.cefr]) || a.word.localeCompare(b.word));
    } else if (settings.studyOrder === "unknown_first") {
      const weight = (w) => {
        const s = getProgress(w.id).status;
        return s === "unknown" ? 0 : s === null ? 1 : 2;
      };
      base.sort((a, b) => (weight(a) - weight(b)) || (CEFR_RANK[a.cefr] - CEFR_RANK[b.cefr]) || a.word.localeCompare(b.word));
    } else if (settings.studyOrder === "shuffle") {
      base = shuffleArray(base);
    }

    studyDeck = base;

    if (keepWordId != null) {
      const foundIdx = studyDeck.findIndex((w) => w.id === keepWordId);
      currentIdx = foundIdx >= 0 ? foundIdx : 0;
    } else {
      currentIdx = clamp(currentIdx, 0, Math.max(0, studyDeck.length - 1));
    }
    cardRevealed = false;
    renderStudyCard();
  }

  function applyCardMask() {
    const faceEn = document.getElementById("faceEn");
    const faceKo = document.getElementById("faceKo");
    const maskEn = settings.maskMode === "hide-en" && !cardRevealed;
    const maskKo = settings.maskMode === "hide-ko" && !cardRevealed;
    faceEn.classList.toggle("masked", maskEn);
    faceKo.classList.toggle("masked", maskKo);
  }

  function renderStudyCard() {
    const wordObj = studyDeck[currentIdx];
    const btnKnown = document.getElementById("btnMarkKnown");
    const btnUnknown = document.getElementById("btnMarkUnknown");

    if (!wordObj) {
      document.getElementById("cardIndex").textContent = "0 / 0";
      document.getElementById("cardWord").textContent = "표시할 단어가 없습니다";
      document.getElementById("cardIpa").textContent = "";
      document.getElementById("cardKo").textContent = "상단 레벨 또는 상태 필터를 변경해 보세요.";
      document.getElementById("cardKoDetail").textContent = "";
      document.getElementById("cardCefr").textContent = "-";
      document.getElementById("cardPos").textContent = "-";
      document.getElementById("cardStatusBadge").textContent = "-";
      document.getElementById("cardStatusBadge").className = "badge status-badge";
      document.getElementById("cardAudioBadge").textContent = "-";
      document.getElementById("cardReviewStats").textContent = "";
      btnKnown.classList.remove("active");
      btnUnknown.classList.remove("active");
      applyCardMask();
      updateSpeedUI();
      return;
    }

    const p = getProgress(wordObj.id);
    document.getElementById("cardIndex").textContent = `${(currentIdx + 1).toLocaleString()} / ${studyDeck.length.toLocaleString()}`;
    const cefrEl = document.getElementById("cardCefr");
    cefrEl.textContent = wordObj.cefr;
    cefrEl.dataset.level = wordObj.cefr;

    document.getElementById("cardPos").textContent = wordObj.posKo || wordObj.pos || "어휘";
    const statusBadge = document.getElementById("cardStatusBadge");
    if (p.status === "known") {
      statusBadge.textContent = "✓ 맞춤";
      statusBadge.className = "badge status-badge known";
    } else if (p.status === "unknown") {
      statusBadge.textContent = "✕ 안맞춤";
      statusBadge.className = "badge status-badge unknown";
    } else {
      statusBadge.textContent = "미체크";
      statusBadge.className = "badge status-badge";
    }

    document.getElementById("cardAudioBadge").textContent =
      settings.enAccent === "en-GB" ? "UK TTS" : "US TTS";

    document.getElementById("cardWord").textContent = wordObj.word;
    document.getElementById("cardIpa").textContent =
      settings.enAccent === "en-GB"
        ? (wordObj.ipaUk || wordObj.ipaUs || "")
        : (wordObj.ipaUs || wordObj.ipaUk || "");
    document.getElementById("cardKo").textContent = wordObj.ko;
    document.getElementById("cardKoDetail").textContent = "";

    document.getElementById("cardEnDef").textContent = wordObj.enDef || "(영영 정의 없음)";
    document.getElementById("extraDefWrap").classList.toggle("hidden", !wordObj.enDef);
    document.getElementById("cardExtra").classList.toggle("hidden", !extraOpen);
    document.getElementById("btnToggleExtra").textContent = extraOpen
      ? "📖 영영 뜻 접기"
      : "📖 영영 뜻 펼치기";

    btnKnown.classList.toggle("active", p.status === "known");
    btnUnknown.classList.toggle("active", p.status === "unknown");

    document.getElementById("cardReviewStats").textContent = `정답 ${p.correct || 0} · 오답 ${p.wrong || 0}`;

    applyCardMask();
    updateSpeedUI();
  }

  function stepCard(delta) {
    if (!studyDeck.length) return;
    const wasAuto = isAutoPlaying;
    stopAllAudio(false);
    currentIdx = (currentIdx + delta + studyDeck.length) % studyDeck.length;
    cardRevealed = false;
    renderStudyCard();
    if (wasAuto) {
      startAutoPlay();
    }
  }

  function updateGlobalStats() {
    let known = 0;
    let unknown = 0;
    const counts = { ALL: allWords.length, A1: 0, A2: 0, B1: 0, B2: 0, C1: 0 };

    for (const w of allWords) {
      if (counts[w.cefr] != null) counts[w.cefr]++;
      const st = progress[w.id]?.status;
      if (st === "known") known++;
      else if (st === "unknown") unknown++;
    }

    document.getElementById("statKnownTop").textContent = known.toLocaleString();
    document.getElementById("statUnknownTop").textContent = unknown.toLocaleString();
    document.getElementById("statTotalTop").textContent = allWords.length.toLocaleString();

    const total = Math.max(1, allWords.length);
    document.getElementById("progressBarKnown").style.width = `${(known / total) * 100}%`;
    document.getElementById("progressBarUnknown").style.width = `${(unknown / total) * 100}%`;

    document.getElementById("cntAll").textContent = counts.ALL.toLocaleString();
    document.getElementById("cntA1").textContent = counts.A1.toLocaleString();
    document.getElementById("cntA2").textContent = counts.A2.toLocaleString();
    document.getElementById("cntB1").textContent = counts.B1.toLocaleString();
    document.getElementById("cntB2").textContent = counts.B2.toLocaleString();
    document.getElementById("cntC1").textContent = counts.C1.toLocaleString();
  }

  // ==================== Games ====================
  function getGamePool() {
    const scope = document.getElementById("gameScopeSelect").value;
    if (scope === "CURRENT") return studyDeck.length >= 4 ? studyDeck.slice() : allWords.slice();
    if (scope === "ALL") return allWords.slice();
    if (scope === "UNKNOWN") {
      const unk = allWords.filter((w) => getProgress(w.id).status === "unknown");
      if (unk.length < 1) {
        showToast("안맞춤으로 체크된 단어가 아직 없어 전체 단어로 진행합니다.");
        return allWords.slice();
      }
      return unk;
    }
    return allWords.filter((w) => w.cefr === scope);
  }

  function shouldSyncGameStatus() {
    return document.getElementById("chkGameSyncStatus").checked;
  }

  // --- Game 1: Multiple Choice Quiz ---
  function startQuiz() {
    stopAllAudio(false);
    const pool = getGamePool();
    const len = parseInt(document.getElementById("quizLengthSelect").value, 10) || 10;
    const picked = shuffleArray(pool).slice(0, Math.min(len, pool.length));

    quizState.questions = picked;
    quizState.idx = 0;
    quizState.score = 0;
    quizState.streak = 0;
    quizState.missed = [];
    quizState.locked = false;

    document.getElementById("quizArena").classList.remove("hidden");
    document.getElementById("quizResult").classList.add("hidden");
    renderQuizQuestion();
  }

  function renderQuizQuestion() {
    if (quizState.idx >= quizState.questions.length) {
      showQuizResult();
      return;
    }

    quizState.locked = false;
    const q = quizState.questions[quizState.idx];
    const mode = quizState.subMode;

    document.getElementById("quizStep").textContent = `${quizState.idx + 1} / ${quizState.questions.length}`;
    document.getElementById("quizScore").textContent = quizState.score;
    document.getElementById("quizStreak").textContent = `${quizState.streak} 🔥`;

    const cefrEl = document.getElementById("quizCefr");
    cefrEl.textContent = q.cefr;
    cefrEl.dataset.level = q.cefr;

    const qEl = document.getElementById("quizQuestion");
    const subEl = document.getElementById("quizSub");
    const audioBtn = document.getElementById("btnQuizAudio");

    if (mode === "en-to-ko") {
      qEl.textContent = q.word;
      subEl.textContent = q.ipaUs || q.posKo || "";
      audioBtn.classList.remove("hidden");
      playGameWordAudio(q);
    } else if (mode === "ko-to-en") {
      qEl.textContent = q.ko;
      subEl.textContent = q.posKo ? `(${q.posKo})` : "";
      audioBtn.classList.add("hidden");
    } else {
      // listen mode
      qEl.textContent = "🔊 소리를 듣고 뜻을 고르세요";
      subEl.textContent = `${q.cefr} · ${q.posKo || ""}`;
      audioBtn.classList.remove("hidden");
      playGameWordAudio(q);
    }

    // Build 3 distractors from allWords (preferring same CEFR when possible)
    const distractorSource = allWords.filter((w) => w.id !== q.id && w.ko !== q.ko);
    const sameLevel = distractorSource.filter((w) => w.cefr === q.cefr);
    const poolForDist = sameLevel.length >= 10 ? sameLevel : distractorSource;
    const distractors = shuffleArray(poolForDist).slice(0, 3);
    const choices = shuffleArray([q, ...distractors]);

    const optContainer = document.getElementById("quizOptions");
    optContainer.innerHTML = "";
    document.getElementById("quizFeedback").textContent = "";

    for (const c of choices) {
      const btn = document.createElement("button");
      btn.className = "quiz-opt-btn";
      btn.textContent = mode === "ko-to-en" ? c.word : c.ko;
      btn.dataset.id = c.id;
      btn.addEventListener("click", () => handleQuizAnswer(c, btn, q));
      optContainer.appendChild(btn);
    }
  }

  function handleQuizAnswer(chosen, btn, correctWord) {
    if (quizState.locked) return;
    quizState.locked = true;

    const isCorrect = chosen.id === correctWord.id;
    const buttons = document.querySelectorAll("#quizOptions .quiz-opt-btn");
    buttons.forEach((b) => {
      b.disabled = true;
      if (Number(b.dataset.id) === correctWord.id) {
        b.classList.add("correct");
      }
    });

    const fb = document.getElementById("quizFeedback");
    if (isCorrect) {
      quizState.score++;
      quizState.streak++;
      fb.textContent = `✓ 정답! ${correctWord.word} = ${correctWord.ko}`;
      fb.style.color = "var(--known)";
      if (shouldSyncGameStatus()) setWordStatus(correctWord.id, "known", true);
    } else {
      btn.classList.add("wrong");
      quizState.streak = 0;
      quizState.missed.push(correctWord);
      fb.textContent = `✕ 오답! 정답: ${correctWord.word} (${correctWord.ko})`;
      fb.style.color = "var(--unknown)";
      if (shouldSyncGameStatus()) setWordStatus(correctWord.id, "unknown", true);
    }

    if (quizState.subMode === "ko-to-en") {
      playGameWordAudio(correctWord);
    }

    setTimeout(() => {
      quizState.idx++;
      renderQuizQuestion();
    }, isCorrect ? 850 : 1450);
  }

  function showQuizResult() {
    document.getElementById("quizArena").classList.add("hidden");
    const res = document.getElementById("quizResult");
    res.classList.remove("hidden");
    const total = Math.max(1, quizState.questions.length);
    const pct = Math.round((quizState.score / total) * 100);
    document.getElementById("quizResultScore").textContent = `${quizState.score} / ${total} (${pct}%)`;

    const missedEl = document.getElementById("quizResultMissed");
    if (!quizState.missed.length) {
      missedEl.innerHTML = `<p style="text-align:center;color:var(--known);font-weight:700;">🎉 틀린 문제가 없습니다! 완벽해요!</p>`;
    } else {
      missedEl.innerHTML =
        `<p style="font-weight:700;margin-bottom:8px;">틀린 단어 (${quizState.missed.length}개 · 안맞춤에 자동 기록됨)</p>` +
        quizState.missed
          .map(
            (w) =>
              `<div class="missed-item"><strong>${escapeHtml(w.word)}</strong><span>${escapeHtml(w.ko)}</span></div>`
          )
          .join("");
    }
    renderStudyCard();
  }

  async function playGameWordAudio(wordObj) {
    unlockIOSAudio();
    stopAllAudio(false);
    const myRun = ++playRunId;
    await playEnglishWord(wordObj, settings.baseSpeed, myRun);
  }

  // --- Game 2: Card Matching ---
  function startMatchGame() {
    clearInterval(matchState.timerId);
    stopAllAudio(false);

    let pool = getGamePool();
    if (pool.length < 6) pool = allWords.slice();
    const picked = shuffleArray(pool).slice(0, 6);

    const cards = [];
    for (const w of picked) {
      cards.push({ uid: `en-${w.id}`, wordId: w.id, side: "en", label: w.word, wordObj: w, matched: false });
      cards.push({ uid: `ko-${w.id}`, wordId: w.id, side: "ko", label: w.ko, wordObj: w, matched: false });
    }

    matchState = {
      cards: shuffleArray(cards),
      selected: [],
      matchedPairs: 0,
      totalPairs: picked.length,
      moves: 0,
      startTime: null,
      timerId: null,
      locked: false,
    };

    const best = localStorage.getItem(STORAGE_MATCH_BEST);
    document.getElementById("matchBest").textContent = best ? `${Number(best).toFixed(1)}초` : "-";
    document.getElementById("matchLeft").textContent = matchState.totalPairs;
    document.getElementById("matchMoves").textContent = "0";
    document.getElementById("matchTimer").textContent = "0.0초";
    document.getElementById("matchBanner").classList.add("hidden");

    renderMatchBoard();
  }

  function renderMatchBoard() {
    const grid = document.getElementById("matchGrid");
    grid.innerHTML = "";
    for (const card of matchState.cards) {
      const btn = document.createElement("button");
      btn.className = "match-card";
      if (card.matched) btn.classList.add("matched");
      if (matchState.selected.includes(card)) btn.classList.add("selected");
      btn.innerHTML = `<span class="lang-tag">${card.side === "en" ? "EN" : "KO"}</span><span>${escapeHtml(card.label)}</span>`;
      btn.dataset.uid = card.uid;
      btn.addEventListener("click", () => onMatchCardClick(card, btn));
      grid.appendChild(btn);
    }
  }

  function onMatchCardClick(card, btn) {
    if (matchState.locked || card.matched || matchState.selected.includes(card)) return;

    if (!matchState.startTime) {
      matchState.startTime = performance.now();
      matchState.timerId = setInterval(() => {
        const sec = (performance.now() - matchState.startTime) / 1000;
        document.getElementById("matchTimer").textContent = `${sec.toFixed(1)}초`;
      }, 100);
    }

    if (card.side === "en") {
      playGameWordAudio(card.wordObj);
    }

    matchState.selected.push(card);
    btn.classList.add("selected");

    if (matchState.selected.length === 2) {
      matchState.moves++;
      document.getElementById("matchMoves").textContent = matchState.moves;
      const [c1, c2] = matchState.selected;

      if (c1.wordId === c2.wordId && c1.side !== c2.side) {
        c1.matched = true;
        c2.matched = true;
        matchState.matchedPairs++;
        matchState.selected = [];
        document.getElementById("matchLeft").textContent = matchState.totalPairs - matchState.matchedPairs;
        if (shouldSyncGameStatus()) setWordStatus(c1.wordId, "known", true);
        renderMatchBoard();

        if (matchState.matchedPairs === matchState.totalPairs) {
          clearInterval(matchState.timerId);
          const elapsed = (performance.now() - matchState.startTime) / 1000;
          const prevBest = parseFloat(localStorage.getItem(STORAGE_MATCH_BEST) || "99999");
          let msg = `🎉 클리어! ${elapsed.toFixed(1)}초 (${matchState.moves}회 시도)`;
          if (elapsed < prevBest) {
            localStorage.setItem(STORAGE_MATCH_BEST, elapsed.toFixed(2));
            document.getElementById("matchBest").textContent = `${elapsed.toFixed(1)}초`;
            msg += " 🏆 신기록!";
          }
          const banner = document.getElementById("matchBanner");
          banner.textContent = msg;
          banner.classList.remove("hidden");
          renderStudyCard();
        }
      } else {
        matchState.locked = true;
        if (shouldSyncGameStatus()) {
          setWordStatus(c1.wordId, "unknown", true);
        }
        document.querySelectorAll(".match-card.selected").forEach((el) => el.classList.add("mismatch"));
        setTimeout(() => {
          matchState.selected = [];
          matchState.locked = false;
          renderMatchBoard();
        }, 420);
      }
    }
  }

  // --- Game 3: Spelling Dictation ---
  function initSpellingGame() {
    spellState.pool = shuffleArray(getGamePool());
    nextSpellingWord();
  }

  function buildSpellingHint(word, revealCount) {
    let shown = 0;
    return word
      .split("")
      .map((ch) => {
        if (ch === " " || ch === "-" || ch === "'") return ch;
        if (shown < revealCount) {
          shown++;
          return ch;
        }
        return "_";
      })
      .join(" ");
  }

  function nextSpellingWord() {
    if (!spellState.pool.length) {
      spellState.pool = shuffleArray(getGamePool());
    }
    spellState.current = spellState.pool.pop();
    spellState.hintChars = 1;
    spellState.answered = false;

    const w = spellState.current;
    const cefrEl = document.getElementById("spellCefr");
    cefrEl.textContent = w.cefr;
    cefrEl.dataset.level = w.cefr;

    document.getElementById("spellKo").textContent = w.ko;
    document.getElementById("spellHint").textContent = `힌트 (${w.word.length}글자): ${buildSpellingHint(w.word, 1)}`;
    document.getElementById("spellInput").value = "";
    document.getElementById("spellFeedback").textContent = "";
    document.getElementById("spellInput").focus();

    playGameWordAudio(w);
  }

  function checkSpellingSubmit(e) {
    e.preventDefault();
    if (!spellState.current || spellState.answered) return;
    const input = document.getElementById("spellInput").value.trim().toLowerCase();
    const target = spellState.current.word.trim().toLowerCase();
    const fb = document.getElementById("spellFeedback");

    if (!input) return;

    if (input === target) {
      spellState.answered = true;
      spellState.correct++;
      spellState.streak++;
      fb.textContent = `✓ 정답입니다! "${spellState.current.word}"`;
      fb.style.color = "var(--known)";
      if (shouldSyncGameStatus()) setWordStatus(spellState.current.id, "known", true);
      updateSpellingHud();
      setTimeout(() => nextSpellingWord(), 950);
    } else {
      spellState.wrong++;
      spellState.streak = 0;
      fb.textContent = `✕ 다시 시도해 보세요! (입력: "${input}")`;
      fb.style.color = "var(--unknown)";
      if (shouldSyncGameStatus()) setWordStatus(spellState.current.id, "unknown", true);
      updateSpellingHud();
    }
  }

  function updateSpellingHud() {
    document.getElementById("spellCorrect").textContent = spellState.correct;
    document.getElementById("spellWrong").textContent = spellState.wrong;
    document.getElementById("spellStreak").textContent = `${spellState.streak} 🔥`;
  }

  // ==================== Word List Tab ====================
  function getFilteredListWords() {
    const q = document.getElementById("listSearch").value.trim().toLowerCase();
    const cefr = document.getElementById("listCefrFilter").value;
    const stFilter = document.getElementById("listStatusFilter").value;

    return allWords.filter((w) => {
      if (cefr !== "ALL" && w.cefr !== cefr) return false;
      const st = getProgress(w.id).status;
      if (stFilter === "known" && st !== "known") return false;
      if (stFilter === "unknown" && st !== "unknown") return false;
      if (stFilter === "unseen" && st !== null) return false;
      if (q && !w.word.toLowerCase().includes(q) && !w.ko.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function renderWordList() {
    const filtered = getFilteredListWords();
    document.getElementById("listCount").textContent = `${filtered.length.toLocaleString()}개`;

    const totalPages = Math.max(1, Math.ceil(filtered.length / LIST_PAGE_SIZE));
    listPage = clamp(listPage, 1, totalPages);
    const slice = filtered.slice((listPage - 1) * LIST_PAGE_SIZE, listPage * LIST_PAGE_SIZE);

    const tbody = document.getElementById("listTableBody");
    const maskEnClass = listMaskMode === "hide-en" ? "mask-cell is-masked" : "";
    const maskKoClass = listMaskMode === "hide-ko" ? "mask-cell is-masked" : "";

    tbody.innerHTML = slice
      .map((w) => {
        const st = getProgress(w.id).status;
        return `
          <tr data-id="${w.id}">
            <td>${w.id}</td>
            <td><span class="badge cefr" data-level="${w.cefr}">${w.cefr}</span></td>
            <td>
              <div class="cell-word-wrap">
                <button class="tbl-btn" data-act="speak-en" data-id="${w.id}" title="영어 듣기">🔊</button>
                <span class="${maskEnClass}" data-act="peek">
                  <span class="tbl-word">${escapeHtml(w.word)}</span>
                  <span class="tbl-ipa">${escapeHtml(w.ipaUs || "")}</span>
                </span>
              </div>
            </td>
            <td>
              <div class="cell-word-wrap">
                <button class="tbl-btn" data-act="speak-ko" data-id="${w.id}" title="한글 듣기">🔊</button>
                <span class="${maskKoClass}" data-act="peek">${escapeHtml(w.ko)}</span>
              </div>
            </td>
            <td>
              <div class="tbl-check-group">
                <button class="tbl-btn known ${st === "known" ? "active" : ""}" data-act="known" data-id="${w.id}">✓ 맞춤</button>
                <button class="tbl-btn unknown ${st === "unknown" ? "active" : ""}" data-act="unknown" data-id="${w.id}">✕ 안맞춤</button>
              </div>
            </td>
            <td>
              <button class="tbl-btn" data-act="jump" data-id="${w.id}">카드로 →</button>
            </td>
          </tr>
        `;
      })
      .join("");

    renderPagination(totalPages);
  }

  function renderPagination(totalPages) {
    const el = document.getElementById("listPagination");
    if (totalPages <= 1) {
      el.innerHTML = "";
      return;
    }

    const pages = [];
    const addBtn = (label, target, disabled = false, active = false) => {
      pages.push(
        `<button class="page-btn ${active ? "active" : ""}" data-page="${target}" ${disabled ? "disabled" : ""}>${label}</button>`
      );
    };

    addBtn("« 처음", 1, listPage === 1);
    addBtn("‹ 이전", listPage - 1, listPage === 1);

    const start = Math.max(1, listPage - 2);
    const end = Math.min(totalPages, listPage + 2);
    for (let p = start; p <= end; p++) {
      addBtn(String(p), p, false, p === listPage);
    }

    addBtn("다음 ›", listPage + 1, listPage === totalPages);
    addBtn(`끝 (${totalPages}) »`, totalPages, listPage === totalPages);

    el.innerHTML = pages.join("");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeAttr(str) {
    return escapeHtml(str).replace(/'/g, "&#39;");
  }

  // ==================== Event Bindings ====================
  function bindEvents() {
    // Tabs
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        if (target !== "study") stopAllAudio(false);

        document.querySelectorAll(".nav-btn").forEach((b) => {
          b.classList.toggle("active", b === btn);
          b.setAttribute("aria-selected", b === btn ? "true" : "false");
        });
        document.querySelectorAll(".tab-panel").forEach((p) => {
          p.classList.toggle("active", p.id === `tab-${target}`);
        });

        if (target === "list") renderWordList();
        if (target === "games") {
          if (currentGameTab === "quiz" && !quizState.questions.length) startQuiz();
          if (currentGameTab === "match" && !matchState.cards.length) startMatchGame();
          if (currentGameTab === "spelling" && !spellState.current) initSpellingGame();
        }
      });
    });

    // Dark Mode
    document.getElementById("btnTheme").addEventListener("click", () => {
      settings.theme = settings.theme === "dark" ? "light" : "dark";
      saveSettings();
      applyTheme();
    });

    // Study CEFR filter
    document.querySelectorAll("#studyCefrGroup .chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        stopAllAudio(false);
        settings.studyCefr = chip.dataset.cefr;
        settings.studyDay = "ALL";
        saveSettings();
        document.querySelectorAll("#studyCefrGroup .chip").forEach((c) => c.classList.toggle("active", c === chip));
        currentIdx = 0;
        rebuildStudyDeck();
      });
    });

    document.getElementById("studyStatusFilter").addEventListener("change", (e) => {
      stopAllAudio(false);
      settings.studyStatus = e.target.value;
      settings.studyDay = "ALL";
      saveSettings();
      currentIdx = 0;
      rebuildStudyDeck();
    });

    document.getElementById("studyDayFilter").addEventListener("change", (e) => {
      stopAllAudio(false);
      settings.studyDay = e.target.value;
      saveSettings();
      currentIdx = 0;
      rebuildStudyDeck();
    });

    document.getElementById("studyOrderSelect").addEventListener("change", (e) => {
      stopAllAudio(false);
      settings.studyOrder = e.target.value;
      saveSettings();
      currentIdx = 0;
      rebuildStudyDeck();
    });

    document.getElementById("btnReshuffle").addEventListener("click", () => {
      stopAllAudio(false);
      settings.studyOrder = "shuffle";
      document.getElementById("studyOrderSelect").value = "shuffle";
      saveSettings();
      shuffleSeed++;
      currentIdx = 0;
      rebuildStudyDeck();
      showToast("단어 순서를 랜덤으로 섞었습니다.");
    });

    // Mask Mode
    document.querySelectorAll("#maskModeGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        settings.maskMode = btn.dataset.mask;
        cardRevealed = false;
        saveSettings();
        document.querySelectorAll("#maskModeGroup .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        applyCardMask();
      });
    });

    // Clicking faces to toggle reveal
    document.getElementById("faceEn").addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      if (settings.maskMode === "hide-en") {
        cardRevealed = !cardRevealed;
        applyCardMask();
      }
    });
    document.getElementById("faceKo").addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      if (settings.maskMode === "hide-ko") {
        cardRevealed = !cardRevealed;
        applyCardMask();
      }
    });

    // Veil audio-only buttons (listen WITHOUT unmasking!)
    document.getElementById("btnVeilSpeakEn").addEventListener("click", (e) => {
      e.stopPropagation();
      playSingleWordNow("en");
    });
    document.getElementById("btnVeilSpeakKo").addEventListener("click", (e) => {
      e.stopPropagation();
      playSingleWordNow("ko");
    });

    // Normal speak buttons
    document.getElementById("btnSpeakEn").addEventListener("click", () => playSingleWordNow("en"));
    document.getElementById("btnSpeakKo").addEventListener("click", () => playSingleWordNow("ko"));
    document.getElementById("btnSpeakDef").addEventListener("click", () => playSingleWordNow("def"));

    // Toggle extra def/example
    document.getElementById("btnToggleExtra").addEventListener("click", () => {
      extraOpen = !extraOpen;
      renderStudyCard();
    });

    // Mark Known / Unknown / Clear
    document.getElementById("btnMarkKnown").addEventListener("click", () => markCurrentCard("known"));
    document.getElementById("btnMarkUnknown").addEventListener("click", () => markCurrentCard("unknown"));
    document.getElementById("btnMarkClear").addEventListener("click", () => markCurrentCard(null));

    // Prev / Next
    document.getElementById("btnPrev").addEventListener("click", () => stepCard(-1));
    document.getElementById("btnNext").addEventListener("click", () => stepCard(1));

    // Listen Mode Tiles
    document.querySelectorAll("#listenModeGroup .mode-tile").forEach((tile) => {
      tile.addEventListener("click", () => {
        settings.listenMode = tile.dataset.mode;
        saveSettings();
        document.querySelectorAll("#listenModeGroup .mode-tile").forEach((t) => t.classList.toggle("active", t === tile));
        if (isAutoPlaying) {
          startAutoPlay();
        }
      });
    });

    document.getElementById("btnAutoPlay").addEventListener("click", toggleAutoPlay);
    document.getElementById("btnReplayOne").addEventListener("click", () => playSingleWordNow(null));

    document.getElementById("repeatCountSelect").addEventListener("change", (e) => {
      settings.repeatCount = parseInt(e.target.value, 10) || 1;
      saveSettings();
    });

    document.getElementById("chkAutoReveal").addEventListener("change", (e) => {
      settings.autoReveal = e.target.checked;
      saveSettings();
    });

    document.getElementById("chkLoopDeck").addEventListener("change", (e) => {
      settings.loopDeck = e.target.checked;
      saveSettings();
    });

    // Speed Controls
    const speedSlider = document.getElementById("speedSlider");
    speedSlider.addEventListener("input", (e) => {
      settings.baseSpeed = parseFloat(e.target.value);
      saveSettings();
      updateSpeedUI();
    });

    document.querySelectorAll("#speedPresets .preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        settings.baseSpeed = parseFloat(btn.dataset.speed);
        speedSlider.value = settings.baseSpeed;
        saveSettings();
        updateSpeedUI();
      });
    });

    document.getElementById("gapSlider").addEventListener("input", (e) => {
      settings.gapSec = parseFloat(e.target.value);
      saveSettings();
      updateSpeedUI();
    });

    // Volume Balance & Quick Accent Switcher
    document.getElementById("enVolSlider").addEventListener("input", (e) => {
      settings.enVolume = parseFloat(e.target.value);
      document.getElementById("enVolVal").textContent = `${Math.round(settings.enVolume * 100)}%`;
      saveSettings();
    });

    document.getElementById("koVolSlider").addEventListener("input", (e) => {
      settings.koVolume = parseFloat(e.target.value);
      document.getElementById("koVolVal").textContent = `${Math.round(settings.koVolume * 100)}%`;
      saveSettings();
    });

    document.querySelectorAll("#quickAccentGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        settings.enAccent = btn.dataset.accent;
        settings.enVoiceURI = "";
        saveSettings();
        syncAccentUI();
        renderStudyCard();
        showToast(settings.enAccent === "en-GB" ? "영국식 발음 (en-GB) 적용" : "미국식 발음 (en-US) 적용");
      });
    });

    // Auto-Speed Toggle & Mode
    document.getElementById("chkAutoSpeed").addEventListener("change", (e) => {
      settings.autoSpeed = e.target.checked;
      autoSessionSteps = 0;
      saveSettings();
      updateSpeedUI();
    });

    document.querySelectorAll('input[name="autoSpeedMode"]').forEach((radio) => {
      radio.addEventListener("change", (e) => {
        settings.autoSpeedMode = e.target.value;
        autoSessionSteps = 0;
        saveSettings();
        updateSpeedUI();
      });
    });

    // Games Tab Switching
    document.querySelectorAll("#gameTypeGroup .game-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        stopAllAudio(false);
        currentGameTab = tab.dataset.game;
        document.querySelectorAll("#gameTypeGroup .game-tab").forEach((t) => t.classList.toggle("active", t === tab));
        document.querySelectorAll(".game-pane").forEach((p) => p.classList.toggle("active", p.id === `game-${currentGameTab}`));
        if (currentGameTab === "quiz") startQuiz();
        if (currentGameTab === "match") startMatchGame();
        if (currentGameTab === "spelling") initSpellingGame();
      });
    });

    document.getElementById("gameScopeSelect").addEventListener("change", () => {
      if (currentGameTab === "quiz") startQuiz();
      if (currentGameTab === "match") startMatchGame();
      if (currentGameTab === "spelling") initSpellingGame();
    });

    // Quiz Controls
    document.querySelectorAll("#quizSubModeGroup .seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        quizState.subMode = btn.dataset.qmode;
        document.querySelectorAll("#quizSubModeGroup .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
        startQuiz();
      });
    });
    document.getElementById("btnStartQuiz").addEventListener("click", startQuiz);
    document.getElementById("btnRestartQuiz").addEventListener("click", startQuiz);
    document.getElementById("btnQuizAudio").addEventListener("click", () => {
      const q = quizState.questions[quizState.idx];
      if (q) playGameWordAudio(q);
    });

    // Match Controls
    document.getElementById("btnNewMatch").addEventListener("click", startMatchGame);

    // Spelling Controls
    document.getElementById("spellForm").addEventListener("submit", checkSpellingSubmit);
    document.getElementById("btnSpellSpeak").addEventListener("click", () => {
      if (spellState.current) playGameWordAudio(spellState.current);
    });
    document.getElementById("btnSpellShowHint").addEventListener("click", () => {
      if (!spellState.current) return;
      spellState.hintChars = Math.min(spellState.current.word.length, spellState.hintChars + 1);
      document.getElementById("spellHint").textContent =
        `힌트 (${spellState.current.word.length}글자): ${buildSpellingHint(spellState.current.word, spellState.hintChars)}`;
    });
    document.getElementById("btnSpellSkip").addEventListener("click", () => {
      if (!spellState.current) return;
      spellState.answered = true;
      spellState.wrong++;
      spellState.streak = 0;
      const fb = document.getElementById("spellFeedback");
      fb.textContent = `정답: ${spellState.current.word} (${spellState.current.ko})`;
      fb.style.color = "var(--warn)";
      if (shouldSyncGameStatus()) setWordStatus(spellState.current.id, "unknown", true);
      updateSpellingHud();
      playGameWordAudio(spellState.current);
    });
    document.getElementById("btnSpellNext").addEventListener("click", nextSpellingWord);

    // Word List Controls
    let searchDebounce = null;
    document.getElementById("listSearch").addEventListener("input", () => {
      clearTimeout(searchDebounce);
      searchDebounce = setTimeout(() => {
        listPage = 1;
        renderWordList();
      }, 150);
    });
    document.getElementById("listCefrFilter").addEventListener("change", () => {
      listPage = 1;
      renderWordList();
    });
    document.getElementById("listStatusFilter").addEventListener("change", () => {
      listPage = 1;
      renderWordList();
    });
    document.getElementById("listMaskSelect").addEventListener("change", (e) => {
      listMaskMode = e.target.value;
      renderWordList();
    });

    document.getElementById("listTableBody").addEventListener("click", (e) => {
      const peek = e.target.closest('[data-act="peek"]');
      if (peek) {
        peek.classList.toggle("is-masked");
        return;
      }
      const btn = e.target.closest("button[data-act]");
      if (!btn) return;
      const act = btn.dataset.act;
      const id = Number(btn.dataset.id);
      const wordObj = wordsById.get(id);
      if (!wordObj) return;

      if (act === "speak-en") {
        unlockIOSAudio();
        stopAllAudio(false);
        playEnglishWord(wordObj, settings.baseSpeed, ++playRunId);
      } else if (act === "speak-ko") {
        unlockIOSAudio();
        stopAllAudio(false);
        playKoreanWord(wordObj, settings.baseSpeed, ++playRunId);
      } else if (act === "known" || act === "unknown") {
        const cur = getProgress(id).status;
        setWordStatus(id, cur === act ? null : act, cur !== act);
        renderWordList();
        renderStudyCard();
      } else if (act === "jump") {
        // Switch to study tab focused on this word
        settings.studyCefr = "ALL";
        settings.studyStatus = "ALL";
        settings.studyDay = "ALL";
        saveSettings();
        syncStudyFilterUI();
        rebuildStudyDeck(id);
        document.querySelector('.nav-btn[data-tab="study"]').click();
        showToast(`"${wordObj.word}" 카드로 이동했습니다.`);
      }
    });

    document.getElementById("listPagination").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-page]");
      if (!btn || btn.disabled) return;
      listPage = Number(btn.dataset.page);
      renderWordList();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });

    // Settings Modal
    const modal = document.getElementById("settingsModal");
    document.getElementById("btnSettings").addEventListener("click", () => {
      loadVoices();
      modal.classList.remove("hidden");
    });
    document.getElementById("btnCloseSettings").addEventListener("click", () => modal.classList.add("hidden"));
    modal.addEventListener("click", (e) => {
      if (e.target === modal) modal.classList.add("hidden");
    });

    document.querySelectorAll('input[name="enAccent"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        settings.enAccent = e.target.value;
        settings.enVoiceURI = "";
        saveSettings();
        syncAccentUI();
        renderStudyCard();
      });
    });

    document.getElementById("enVoiceSelect").addEventListener("change", (e) => {
      settings.enVoiceURI = e.target.value;
      saveSettings();
    });
    document.getElementById("koVoiceSelect").addEventListener("change", (e) => {
      settings.koVoiceURI = e.target.value;
      saveSettings();
    });

    document.getElementById("btnTestEnVoice").addEventListener("click", () => {
      stopAllAudio(false);
      const sample = studyDeck[currentIdx] || allWords[0];
      playEnglishWord(sample, settings.baseSpeed, ++playRunId);
    });
    document.getElementById("btnTestKoVoice").addEventListener("click", () => {
      stopAllAudio(false);
      speakTTS("옥스포드 초급 영단어 한국어 음성 테스트입니다.", "ko-KR", settings.baseSpeed, ++playRunId);
    });

    // Export / Import / Reset Progress
    document.getElementById("btnExportProgress").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify({ progress, exportedAt: new Date().toISOString() }, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `oxford3000-progress-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast("학습 기록을 JSON 파일로 백업했습니다.");
    });

    document.getElementById("inputImportProgress").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          progress = parsed.progress || parsed;
          saveProgress();
          updateGlobalStats();
          renderStudyCard();
          renderWordList();
          showToast("학습 기록을 성공적으로 복원했습니다.");
        } catch {
          showToast("올바른 JSON 백업 파일이 아닙니다.");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    document.getElementById("btnResetProgress").addEventListener("click", () => {
      if (!confirm("모든 맞춤/안맞춤 학습 기록을 초기화할까요?")) return;
      progress = {};
      saveProgress();
      updateGlobalStats();
      rebuildStudyDeck();
      renderWordList();
      showToast("학습 기록이 초기화되었습니다.");
    });

    // Keyboard Shortcuts (Study Tab)
    document.addEventListener("keydown", (e) => {
      if (e.target.matches("input, textarea, select")) return;
      if (!document.getElementById("tab-study").classList.contains("active")) return;
      if (!modal.classList.contains("hidden")) {
        if (e.key === "Escape") modal.classList.add("hidden");
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        toggleAutoPlay();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepCard(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepCard(-1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (settings.maskMode !== "none") {
          cardRevealed = !cardRevealed;
          applyCardMask();
        }
      } else if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        playSingleWordNow(null);
      } else if (e.key.toLowerCase() === "e") {
        e.preventDefault();
        playSingleWordNow("en");
      } else if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        playSingleWordNow("ko");
      } else if (e.key === "1") {
        e.preventDefault();
        markCurrentCard("known");
      } else if (e.key === "2") {
        e.preventDefault();
        markCurrentCard("unknown");
      } else if (e.key === "0") {
        e.preventDefault();
        markCurrentCard(null);
      }
    });
  }

  function markCurrentCard(status) {
    const wordObj = studyDeck[currentIdx];
    if (!wordObj) return;
    setWordStatus(wordObj.id, status, status !== null);
    renderStudyCard();
    if (status === "known") showToast(`✓ "${wordObj.word}" 맞춤(외움) 체크!`);
    else if (status === "unknown") showToast(`✕ "${wordObj.word}" 안맞춤(복습) 체크!`);
    else showToast(`↺ "${wordObj.word}" 체크 해제`);
  }

  function syncAccentUI() {
    const accent = settings.enAccent || "en-US";
    document.querySelectorAll('input[name="enAccent"]').forEach((r) => {
      r.checked = r.value === accent;
    });
    document.querySelectorAll("#quickAccentGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.accent === accent);
    });
  }

  function syncStudyFilterUI() {
    // Clamp legacy enVolume values (> 1.0) from older MP3 booster settings
    settings.enVolume = clamp(Number(settings.enVolume) || 1.0, 0.3, 1.0);
    settings.koVolume = clamp(Number(settings.koVolume) || 0.85, 0.2, 1.0);

    document.querySelectorAll("#studyCefrGroup .chip").forEach((c) => {
      c.classList.toggle("active", c.dataset.cefr === settings.studyCefr);
    });
    document.getElementById("studyStatusFilter").value = settings.studyStatus;
    document.getElementById("studyOrderSelect").value = settings.studyOrder;
    document.querySelectorAll("#maskModeGroup .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.mask === settings.maskMode);
    });
    document.querySelectorAll("#listenModeGroup .mode-tile").forEach((t) => {
      t.classList.toggle("active", t.dataset.mode === settings.listenMode);
    });
    document.getElementById("repeatCountSelect").value = String(settings.repeatCount);
    document.getElementById("chkAutoReveal").checked = !!settings.autoReveal;
    document.getElementById("chkLoopDeck").checked = !!settings.loopDeck;
    document.getElementById("speedSlider").value = settings.baseSpeed;
    document.getElementById("gapSlider").value = settings.gapSec;
    document.getElementById("enVolSlider").value = settings.enVolume;
    document.getElementById("enVolVal").textContent = `${Math.round(settings.enVolume * 100)}%`;
    document.getElementById("koVolSlider").value = settings.koVolume;
    document.getElementById("koVolVal").textContent = `${Math.round(settings.koVolume * 100)}%`;
    document.getElementById("chkAutoSpeed").checked = !!settings.autoSpeed;

    document.querySelectorAll('input[name="autoSpeedMode"]').forEach((r) => {
      r.checked = r.value === settings.autoSpeedMode;
    });
    syncAccentUI();
  }

  // ==================== Init ====================
  async function init() {
    applyTheme();
    syncStudyFilterUI();
    bindEvents();

    // Unlock iOS audio on first tap anywhere
    document.addEventListener("pointerdown", unlockIOSAudio, { once: true, passive: true });

    // Re-acquire wake lock when returning to tab while auto-playing
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && isAutoPlaying) {
        requestWakeLock();
      }
    });

    // Register Service Worker for offline caching & PWA on iPhone
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "127.0.0.1" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    if ("speechSynthesis" in window) {
      loadVoices();
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }

    try {
      const resp = await fetch("data/oxford3000.json");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      allWords = await resp.json();
      wordsById = new Map(allWords.map((w) => [w.id, w]));

      updateGlobalStats();
      rebuildStudyDeck();
    } catch (err) {
      console.error(err);
      document.getElementById("cardWord").textContent = "데이터 로드 실패";
      document.getElementById("cardKo").textContent = "로컬 서버(python3 server.py)로 실행해 주세요.";
    }
  }

  init();
})();
