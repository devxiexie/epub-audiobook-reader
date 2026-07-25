const homeEl = document.getElementById("home");
const readerEl = document.getElementById("reader");
const viewerEl = document.getElementById("viewer");
const titleEl = document.getElementById("book-title");
const authorEl = document.getElementById("book-author");
const dropOverlay = document.getElementById("drop-overlay");
const statusEl = document.getElementById("sentence-status");
const shelfEl = document.getElementById("shelf");
const emptyStateEl = document.getElementById("empty-state");
const playBtn = document.getElementById("play-btn");
const rewindSentBtn = document.getElementById("rewind-sent-btn");
const rewindParaBtn = document.getElementById("rewind-para-btn");
const skipSentBtn = document.getElementById("skip-sent-btn");
const skipParaBtn = document.getElementById("skip-para-btn");
const engineSelect = document.getElementById("engine-select");
const voiceSelect = document.getElementById("voice-select");
const speedRange = document.getElementById("speed-range");
const speedReadout = document.getElementById("speed-readout");
const ttsNotice = document.getElementById("tts-notice");
const tocBtn = document.getElementById("toc-btn");
const tocPanel = document.getElementById("toc-panel");
const themeBtn = document.getElementById("theme-btn");

let book = null;
let rendition = null;
let currentBookId = null;

let lastCfi = null;
let lastPercent = 0;
let saveTimer = null;

let contents = null;
let sentences = [];
let cursor = 0;

const audio = new Audio();
let playing = false;
const synthCache = new Map();
const inFlight = new Map();
const PREFETCH_AHEAD = 2;

let playbackSentenceIndex = -1;
let playbackWords = [];
let lastWordIndex = -1;
let rafId = null;

const HIGHLIGHT_NAME = "tts-sentence";
const WORD_HIGHLIGHT_NAME = "tts-word";

function injectHighlightStyle(doc) {
  if (doc.getElementById("tts-highlight-style")) return;
  const style = doc.createElement("style");
  style.id = "tts-highlight-style";
  style.textContent =
    `::highlight(${HIGHLIGHT_NAME}) { background-color: #fff2a8; color: #111; }` +
    `::highlight(${WORD_HIGHLIGHT_NAME}) { background-color: #ffb01f; color: #000; }`;
  doc.head.appendChild(style);
}

function highlightRange(win, range) {
  if (!win.CSS || !win.CSS.highlights || typeof win.Highlight !== "function")
    return;
  win.CSS.highlights.set(HIGHLIGHT_NAME, new win.Highlight(range));
}

function highlightWord(win, range) {
  if (!win.CSS || !win.CSS.highlights || typeof win.Highlight !== "function")
    return;
  const h = new win.Highlight(range);
  h.priority = 1;
  win.CSS.highlights.set(WORD_HIGHLIGHT_NAME, h);
}

function clearWordHighlight() {
  if (
    contents &&
    contents.window &&
    contents.window.CSS &&
    contents.window.CSS.highlights
  ) {
    contents.window.CSS.highlights.delete(WORD_HIGHLIGHT_NAME);
  }
  lastWordIndex = -1;
}

function updateStatus() {
  if (!sentences.length) {
    statusEl.textContent = "";
    return;
  }
  statusEl.textContent = `Sentence ${Math.min(cursor + 1, sentences.length)} / ${sentences.length}`;
}

function rebuildSentences() {
  const all = rendition.getContents();
  contents = all && all[0];
  sentences = [];
  cursor = 0;
  clearSynthCache();
  if (contents && contents.document) {
    injectHighlightStyle(contents.document);
    sentences = window.extractSentences(contents.document);
    contents.document.addEventListener("click", onSectionClick);
  }
  playbackSentenceIndex = -1;
  playbackWords = [];
  lastWordIndex = -1;
  updateStatus();
}

async function loadVoices() {
  const engineId = engineSelect.value;
  voiceSelect.innerHTML = "<option>Loading…</option>";
  let voices = [];
  try {
    voices = await window.api.tts.voices(engineId);
  } catch (err) {
    console.error("Voice list failed:", err);
  }
  voiceSelect.innerHTML = "";
  for (const v of voices) {
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = v.name;
    voiceSelect.appendChild(opt);
  }
}

function isSpeakable(text) {
  return /[\p{L}\p{N}]/u.test(text || "");
}

function nextSpeakableFrom(i) {
  for (let k = Math.max(0, i); k < sentences.length; k++) {
    if (isSpeakable(sentences[k].text)) return k;
  }
  return -1;
}

function ensureSynthesized(i) {
  if (i < 0 || i >= sentences.length) return Promise.resolve(null);
  if (!isSpeakable(sentences[i].text)) return Promise.resolve(null);
  if (synthCache.has(i)) return Promise.resolve(synthCache.get(i));
  if (inFlight.has(i)) return inFlight.get(i);

  const p = (async () => {
    const res = await window.api.tts.synthesize({
      engine: engineSelect.value,
      voice: voiceSelect.value || undefined,
      text: sentences[i].text,
    });
    const url = URL.createObjectURL(new Blob([res.audio], { type: res.mime }));
    const entry = {
      mime: res.mime,
      url,
      words: res.words,
      fellBack: res.fellBack,
    };
    synthCache.set(i, entry);
    return entry;
  })();
  p.catch(() => {}).finally(() => inFlight.delete(i));
  inFlight.set(i, p);
  return p;
}

function clearSynthCache(keep = null) {
  for (const [i, entry] of synthCache) {
    if (i === keep) continue;
    URL.revokeObjectURL(entry.url);
    synthCache.delete(i);
  }
  for (const i of [...inFlight.keys()]) if (i !== keep) inFlight.delete(i);
}

function setPlaying(v) {
  playing = v;
  playBtn.textContent = v ? "⏸" : "▶";
  playBtn.title = v ? "Pause" : "Play";
}

function applySpeed() {
  const rate = parseFloat(speedRange.value) || 1;
  audio.preservesPitch = true;
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
  speedReadout.textContent = rate.toFixed(1) + "×";
}

function locateWords(text, words) {
  const out = [];
  let idx = 0;
  for (const w of words || []) {
    const tok = (w.text || "").trim();
    if (!tok) continue;
    let pos = text.indexOf(tok, idx);
    if (pos < 0) pos = text.indexOf(tok);
    if (pos < 0) continue;
    out.push({
      start: pos,
      end: pos + tok.length,
      offsetMs: w.offset,
      durationMs: w.duration,
    });
    idx = pos + tok.length;
  }
  return out;
}

function updateWordHighlight() {
  if (playbackSentenceIndex < 0 || !playbackWords.length) return;
  const ms = audio.currentTime * 1000;
  let active = -1;
  for (let k = 0; k < playbackWords.length; k++) {
    if (ms >= playbackWords[k].offsetMs) active = k;
  }
  if (active < 0 || active === lastWordIndex) return;
  lastWordIndex = active;
  const w = playbackWords[active];
  const s = sentences[playbackSentenceIndex];
  if (!s || !s.wordRange) return;
  const r = s.wordRange(w.start, w.end);
  if (r && contents && contents.window) highlightWord(contents.window, r);
}

function startHighlightLoop() {
  if (rafId != null) return;
  const tick = () => {
    updateWordHighlight();
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}
function stopHighlightLoop() {
  if (rafId != null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

async function focusSentence(i) {
  const s = sentences[i];
  if (contents && contents.window) highlightRange(contents.window, s.range);
  try {
    const cfi = contents.cfiFromRange(s.range);
    if (cfi) await rendition.display(cfi);
  } catch (_) {}
}

async function playFrom(i) {
  const j = nextSpeakableFrom(i);
  if (j < 0) {
    ttsNotice.textContent = "Loading next chapter…";
    const advanced = await advanceSection();
    if (!playing) return;
    if (advanced && sentences.length) playFrom(0);
    else {
      setPlaying(false);
      ttsNotice.textContent = "Finished";
    }
    return;
  }

  cursor = j;
  updateStatus();
  await focusSentence(j);

  let entry;
  try {
    ttsNotice.textContent = synthCache.has(j) ? "" : "Synthesizing…";
    entry = await ensureSynthesized(j);
  } catch (err) {
    console.error("Synthesis failed:", err);
    ttsNotice.textContent =
      "Failed: " + (err && err.message ? err.message : err);
    setPlaying(false);
    return;
  }
  if (!playing || !entry) return;

  ttsNotice.textContent = entry.fellBack ? "Offline — using Kokoro voice" : "";

  clearWordHighlight();
  playbackSentenceIndex = j;
  playbackWords = locateWords(sentences[j].text, entry.words);

  audio.src = entry.url;
  audio.currentTime = 0;
  applySpeed();
  try {
    await audio.play();
  } catch (_) {}

  prefetchAhead(j);
}

function prefetchAhead(i) {
  let count = 0;
  for (let k = i + 1; k < sentences.length && count < PREFETCH_AHEAD; k++) {
    if (!isSpeakable(sentences[k].text)) continue;
    ensureSynthesized(k).catch(() => {});
    count++;
  }
}

function advanceSection() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    rendition.once("rendered", () => finish(true));
    Promise.resolve(rendition.next()).then(() => {
      setTimeout(() => finish(false), 1200);
    });
  });
}

function onAudioEnded() {
  if (!playing) return;
  playFrom(cursor + 1);
}

async function togglePlay() {
  if (!sentences.length) return;
  if (playing) {
    setPlaying(false);
    audio.pause();
    saveProgressNow();
    return;
  }
  setPlaying(true);
  const midSentence =
    audio.src &&
    audio.currentTime > 0 &&
    !audio.ended &&
    (!audio.duration || audio.currentTime < audio.duration);
  if (midSentence) {
    try {
      await audio.play();
    } catch (_) {}
  } else {
    playFrom(cursor);
  }
}

function stopPlayback() {
  setPlaying(false);
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  stopHighlightLoop();
  clearWordHighlight();
  playbackSentenceIndex = -1;
  playbackWords = [];
  cursor = 0;
  updateStatus();
  ttsNotice.textContent = "";
  saveProgressNow();
}

const PARA_BLOCKS =
  "p, li, blockquote, h1, h2, h3, h4, h5, h6, div, section, article, td, pre, dd, dt, figcaption";
function paragraphEl(i) {
  const s = sentences[i];
  if (!s || !s.range) return null;
  let node = s.range.startContainer;
  if (node && node.nodeType === 3) node = node.parentElement;
  if (!node || !node.closest) return node || null;
  return node.closest(PARA_BLOCKS) || node;
}

function paragraphStartIndex(i) {
  const el = paragraphEl(i);
  let j = i;
  while (j > 0 && paragraphEl(j - 1) === el) j--;
  return j;
}

function seekTo(i) {
  if (!sentences.length) return;
  const target = Math.max(0, Math.min(i, sentences.length - 1));
  if (playing) {
    playFrom(target);
    return;
  }
  cursor = target;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  stopHighlightLoop();
  clearWordHighlight();
  playbackSentenceIndex = -1;
  playbackWords = [];
  updateStatus();
  focusSentence(target);
  const warm = nextSpeakableFrom(target);
  if (warm >= 0) {
    ensureSynthesized(warm).catch(() => {});
    prefetchAhead(warm);
  }
}

function skipSentence() {
  seekTo(cursor + 1);
}
function rewindSentence() {
  seekTo(cursor - 1);
}

function skipParagraph() {
  const cur = paragraphEl(cursor);
  for (let k = cursor + 1; k < sentences.length; k++) {
    if (paragraphEl(k) !== cur) {
      seekTo(k);
      return;
    }
  }
  seekTo(sentences.length - 1);
}

function rewindParagraph() {
  const start = paragraphStartIndex(cursor);
  if (start < cursor) {
    seekTo(start);
    return;
  }
  if (start > 0) {
    seekTo(paragraphStartIndex(start - 1));
    return;
  }
  seekTo(0);
}

audio.addEventListener("ended", onAudioEnded);
audio.addEventListener("playing", startHighlightLoop);
audio.addEventListener("pause", stopHighlightLoop);
audio.addEventListener("ended", stopHighlightLoop);

function onSectionClick(e) {
  if (!contents || !contents.document || !sentences.length) return;
  const doc = contents.document;
  if (!doc.caretRangeFromPoint) return;
  const caret = doc.caretRangeFromPoint(e.clientX, e.clientY);
  if (!caret) return;
  for (let i = 0; i < sentences.length; i++) {
    const r = sentences[i].range;
    if (!r) continue;
    try {
      if (r.comparePoint(caret.startContainer, caret.startOffset) === 0) {
        setPlaying(true);
        playFrom(i);
        return;
      }
    } catch (_) {}
  }
}

function showReader() {
  homeEl.classList.add("hidden");
  readerEl.classList.remove("hidden");
}
function showHome() {
  readerEl.classList.add("hidden");
  homeEl.classList.remove("hidden");
}

async function openEpubBuffer(arrayBuffer, resume = null) {
  if (rendition) rendition.destroy();
  setPlaying(false);
  audio.pause();
  audio.removeAttribute("src");
  stopHighlightLoop();
  clearSynthCache();
  playbackSentenceIndex = -1;
  playbackWords = [];
  lastWordIndex = -1;
  lastCfi = null;
  lastPercent = 0;
  ttsNotice.textContent = "";
  closeToc();

  engineSelect.value = resume && resume.engine ? resume.engine : "edge";
  await loadVoices();
  if (resume && resume.voice) voiceSelect.value = resume.voice;
  if (resume && resume.speed) speedRange.value = resume.speed;
  applySpeed();

  book = ePub(arrayBuffer);
  rendition = book.renderTo(viewerEl, {
    width: "100%",
    height: "100%",
    flow: "paginated",
    spread: "none",
  });
  rendition.on("rendered", () => rebuildSentences());
  rendition.on("relocated", onRelocated);
  applyReaderTheme();

  await rendition.display(resume && resume.cfi ? resume.cfi : undefined);
  rebuildSentences();
  if (resume && resume.cfi) {
    cursor = firstVisibleSentenceIndex();
    updateStatus();
  }

  const meta = await book.loaded.metadata;
  titleEl.textContent = meta.title || "Untitled";
  authorEl.textContent = meta.creator || "";
  showReader();

  loadToc();
  book.locations.generate(1200).catch(() => {});

  const warm = nextSpeakableFrom(cursor);
  if (warm >= 0) {
    ensureSynthesized(warm).catch(() => {});
    prefetchAhead(warm);
  }
}

async function openBookRecord(record) {
  try {
    const buf = await window.api.readEpub(record.file);
    currentBookId = record.id;
    await openEpubBuffer(buf, record.progress || null);
  } catch (err) {
    console.error("Failed to open book:", err);
    alert("Could not open that book:\n" + err.message);
  }
}

function firstVisibleSentenceIndex() {
  if (!contents || !contents.window || !sentences.length) return 0;
  const w = contents.window.innerWidth;
  const h = contents.window.innerHeight;
  for (let i = 0; i < sentences.length; i++) {
    const r = sentences[i].range;
    if (!r) continue;
    let rect;
    try {
      rect = r.getBoundingClientRect();
    } catch (_) {
      continue;
    }
    if (
      rect &&
      rect.width > 0 &&
      rect.right > 0 &&
      rect.left < w &&
      rect.bottom > 0 &&
      rect.top < h
    ) {
      return i;
    }
  }
  return 0;
}

function onRelocated(location) {
  if (!location || !location.start) return;
  lastCfi = location.start.cfi;
  if (typeof location.start.percentage === "number") {
    lastPercent = Math.round(location.start.percentage * 100);
  }
  scheduleSave();
}

function scheduleSave() {
  if (!currentBookId) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveProgressNow, 700);
}

function saveProgressNow() {
  if (!currentBookId || !lastCfi) return;
  window.api.library.updateProgress(currentBookId, {
    cfi: lastCfi,
    percent: lastPercent,
    engine: engineSelect.value,
    voice: voiceSelect.value,
    speed: parseFloat(speedRange.value) || 1,
  });
}

async function loadToc() {
  tocPanel.innerHTML = "";
  let nav;
  try {
    nav = await book.loaded.navigation;
  } catch (_) {
    return;
  }
  const addItem = (item, isSub) => {
    const btn = document.createElement("button");
    btn.className = "toc-item" + (isSub ? " sub" : "");
    btn.textContent = (item.label || "(untitled)").trim();
    btn.addEventListener("click", () => {
      if (playing) {
        setPlaying(false);
        audio.pause();
      }
      rendition.display(item.href);
      closeToc();
    });
    tocPanel.appendChild(btn);
    (item.subitems || []).forEach((s) => addItem(s, true));
  };
  ((nav && nav.toc) || []).forEach((it) => addItem(it, false));
}
function toggleToc() {
  tocPanel.classList.toggle("hidden");
}
function closeToc() {
  tocPanel.classList.add("hidden");
}

function applyReaderTheme() {
  const light = document.body.classList.contains("light");
  if (rendition && rendition.themes) {
    rendition.themes.override("color", light ? "#1a1a1f" : "#e8e8ea");
    rendition.themes.override("background", light ? "#ffffff" : "#1e1e22");
  }
  document.documentElement.style.setProperty(
    "--reader-bg",
    light ? "#ffffff" : "#1e1e22",
  );
}
function toggleTheme() {
  document.body.classList.toggle("light");
  localStorage.setItem(
    "theme",
    document.body.classList.contains("light") ? "light" : "dark",
  );
  applyReaderTheme();
}
function initTheme() {
  if (localStorage.getItem("theme") === "light")
    document.body.classList.add("light");
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

async function extractMeta(arrayBuffer) {
  const b = ePub(arrayBuffer);
  let title = "Untitled",
    author = "",
    cover = null;
  try {
    const meta = await b.loaded.metadata;
    title = meta.title || title;
    author = meta.creator || "";
    const url = await b.coverUrl();
    if (url) {
      const blob = await (await fetch(url)).blob();
      cover = await blobToDataUrl(blob);
    }
  } catch (err) {
    console.warn("Metadata/cover extraction issue:", err);
  } finally {
    b.destroy();
  }
  return { title, author, cover };
}

async function importBuffers(buffers) {
  for (const buf of buffers) {
    const meta = await extractMeta(buf);
    await window.api.library.add({ ...meta, bytes: buf.slice(0) });
  }
  await loadLibrary();
}

function bookCard(record) {
  const card = document.createElement("div");
  card.className = "card";
  card.dataset.id = record.id;

  const pct =
    record.progress && record.progress.percent ? record.progress.percent : 0;
  const coverInner = record.cover
    ? `<img src="${record.cover}" alt="">`
    : `<div class="placeholder">${record.title}</div>`;

  card.innerHTML = `
    <button class="remove" title="Remove from library">×</button>
    <button class="export" title="Export as audiobook (MP3 per chapter)">⤓</button>
    <div class="cover">${coverInner}</div>
    <div class="card-title"></div>
    <div class="card-author muted"></div>
    <div class="progress"><div class="bar-fill" style="width:${pct}%"></div></div>`;
  card.querySelector(".card-title").textContent = record.title;
  card.querySelector(".card-author").textContent = record.author;

  card.addEventListener("click", () => openBookRecord(record));
  card.querySelector(".remove").addEventListener("click", async (e) => {
    e.stopPropagation();
    if (confirm(`Remove "${record.title}" from your library?`)) {
      await window.api.library.remove(record.id);
      await loadLibrary();
    }
  });
  card.querySelector(".export").addEventListener("click", (e) => {
    e.stopPropagation();
    if (window.AudiobookExport && window.AudiobookExport.openModal) {
      window.AudiobookExport.openModal(record);
    }
  });
  return card;
}

async function loadLibrary() {
  const books = await window.api.library.list();
  shelfEl.innerHTML = "";
  if (!books.length) {
    emptyStateEl.classList.remove("hidden");
    shelfEl.classList.add("hidden");
    return;
  }
  emptyStateEl.classList.add("hidden");
  shelfEl.classList.remove("hidden");
  for (const record of books) shelfEl.appendChild(bookCard(record));
}

async function addViaPicker() {
  const paths = await window.api.openEpubs();
  if (!paths.length) return;
  const buffers = [];
  for (const p of paths) buffers.push(await window.api.readEpub(p));
  await importBuffers(buffers);
}

document.getElementById("add-btn").addEventListener("click", addViaPicker);
document
  .getElementById("add-empty-btn")
  .addEventListener("click", addViaPicker);
playBtn.addEventListener("click", togglePlay);
rewindSentBtn.addEventListener("click", rewindSentence);
rewindParaBtn.addEventListener("click", rewindParagraph);
skipSentBtn.addEventListener("click", skipSentence);
skipParaBtn.addEventListener("click", skipParagraph);
speedRange.addEventListener("input", applySpeed);

function onVoiceChange() {
  clearSynthCache(playing ? cursor : null);
}
engineSelect.addEventListener("change", () => {
  loadVoices().then(onVoiceChange);
});
voiceSelect.addEventListener("change", onVoiceChange);

tocBtn.addEventListener("click", toggleToc);
themeBtn.addEventListener("click", toggleTheme);

document.getElementById("back-btn").addEventListener("click", () => {
  saveProgressNow();
  stopPlayback();
  closeToc();
  currentBookId = null;
  showHome();
  loadLibrary();
});
document.getElementById("next-btn").addEventListener("click", () => {
  if (playing) {
    setPlaying(false);
    audio.pause();
  }
  if (rendition) rendition.next();
});
document.getElementById("prev-btn").addEventListener("click", () => {
  if (playing) {
    setPlaying(false);
    audio.pause();
  }
  if (rendition) rendition.prev();
});

document.addEventListener("keydown", (e) => {
  if (readerEl.classList.contains("hidden") || !rendition) return;
  if (e.key === " ") {
    e.preventDefault();
    togglePlay();
  }
  if (e.key === "ArrowRight") {
    if (playing) {
      setPlaying(false);
      audio.pause();
    }
    rendition.next();
  }
  if (e.key === "ArrowLeft") {
    if (playing) {
      setPlaying(false);
      audio.pause();
    }
    rendition.prev();
  }
});

window.addEventListener("dragover", (e) => {
  e.preventDefault();
  dropOverlay.classList.remove("hidden");
});
window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) dropOverlay.classList.add("hidden");
});
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dropOverlay.classList.add("hidden");
  const files = [...e.dataTransfer.files].filter((f) =>
    f.name.toLowerCase().endsWith(".epub"),
  );
  if (!files.length) return;
  const buffers = [];
  for (const f of files) buffers.push(await f.arrayBuffer());
  await importBuffers(buffers);
});

window.addEventListener("beforeunload", saveProgressNow);

initTheme();
loadLibrary();
loadVoices();
applySpeed();
