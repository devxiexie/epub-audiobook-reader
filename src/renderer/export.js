(function () {
  const MAX_CHARS = 3000;
  const DEFAULT_CONCURRENCY = 3;

  function sanitizeName(name, fallback = "Untitled") {
    const cleaned = String(name || "")
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
      .replace(/\s+/g, " ")
      .replace(/[. ]+$/, "")
      .trim();
    return cleaned || fallback;
  }

  function pad(n, total) {
    const width = Math.max(3, String(total).length);
    return String(n).padStart(width, "0");
  }

  function chunkText(text, maxChars = MAX_CHARS) {
    const sentences = (window.segmentSentences(text) || [])
      .map((s) => s.text.trim())
      .filter(Boolean);
    const chunks = [];
    let cur = "";
    const flush = () => {
      if (cur.trim()) chunks.push(cur.trim());
      cur = "";
    };

    for (const s of sentences) {
      if (s.length > maxChars) {
        flush();
        let rest = s;
        while (rest.length > maxChars) {
          let cut = rest.lastIndexOf(" ", maxChars);
          if (cut <= 0) cut = maxChars;
          chunks.push(rest.slice(0, cut).trim());
          rest = rest.slice(cut);
        }
        cur = rest.trim();
        continue;
      }
      if (cur.length + s.length + 1 > maxChars) flush();
      cur = cur ? `${cur} ${s}` : s;
    }
    flush();
    return chunks;
  }

  async function sectionText(book, section) {
    await section.load(book.load.bind(book));
    let text = "";
    try {
      const doc = section.document;
      if (doc && doc.body) {
        const sentences = window.extractSentences(doc) || [];
        text = sentences.map((s) => s.text).join(" ");
      }
    } finally {
      section.unload();
    }
    return text.trim();
  }

  function buildTitleMap(book, toc) {
    const byHref = {};
    const walk = (items) => {
      for (const it of items || []) {
        if (it.href) {
          const sec = book.spine.get(it.href.split("#")[0]);
          if (sec && !byHref[sec.href] && it.label)
            byHref[sec.href] = it.label.trim();
        }
        if (it.subitems && it.subitems.length) walk(it.subitems);
      }
    };
    walk(toc);
    return byHref;
  }

  async function pool(items, n, worker) {
    let next = 0;
    const runners = Array.from(
      { length: Math.min(n, items.length) },
      async () => {
        for (;;) {
          const i = next++;
          if (i >= items.length) return;
          await worker(items[i], i);
        }
      },
    );
    await Promise.all(runners);
  }

  async function planExport(record, onProgress) {
    const buf = await window.api.readEpub(record.file);
    const book = ePub(buf);
    await book.ready;

    let meta = {};
    try {
      meta = await book.loaded.metadata;
    } catch (_) {
      meta = {};
    }
    const title = record.title || meta.title || "Untitled";
    const author = record.author || meta.creator || "";

    let toc = [];
    try {
      const nav = await book.loaded.navigation;
      toc = (nav && nav.toc) || [];
    } catch (_) {
      toc = [];
    }
    const titleByHref = buildTitleMap(book, toc);

    const items = book.spine.spineItems.filter((s) => s.linear !== false);
    const found = [];
    for (let i = 0; i < items.length; i++) {
      const section = items[i];
      const text = await sectionText(book, section);
      if (onProgress)
        onProgress({ phase: "scan", scanned: i + 1, scanTotal: items.length });
      if (!text) continue;
      found.push({
        href: section.href,
        title: titleByHref[section.href] || "",
        text,
      });
    }

    const total = found.length;
    const chapters = found.map((c, idx) => {
      const n = idx + 1;
      const label = c.title || `Chapter ${n}`;
      return {
        number: n,
        total,
        title: label,
        text: c.text,
        filename: `${pad(n, total)} - ${sanitizeName(label, `Chapter ${n}`)}.mp3`,
      };
    });

    return { book, title, author, chapters };
  }

  async function run(record, opts) {
    const { baseDir, voice } = opts;
    const concurrency = opts.concurrency || DEFAULT_CONCURRENCY;
    const onProgress = opts.onProgress || (() => {});
    const token = opts.token || { cancelled: false };

    const { book, title, author, chapters } = await planExport(
      record,
      onProgress,
    );
    const total = chapters.length;

    const result = {
      total,
      written: 0,
      skipped: 0,
      failed: [],
      cancelled: false,
      bookDir: null,
    };

    try {
      if (!total) return result;

      const bookDir = await window.api.exportBook.prepareDir({
        baseDir,
        author,
        title,
        coverDataUrl: record.cover || null,
      });
      result.bookDir = bookDir;

      let done = 0;
      const report = (current) =>
        onProgress({
          phase: "synth",
          total,
          done,
          written: result.written,
          skipped: result.skipped,
          failed: result.failed.length,
          current,
        });
      report("");

      await pool(chapters, concurrency, async (ch) => {
        if (token.cancelled) return;

        const exists = await window.api.exportBook.chapterExists({
          bookDir,
          filename: ch.filename,
        });
        if (exists) {
          result.skipped++;
          done++;
          report(ch.title);
          return;
        }

        try {
          const chunks = chunkText(ch.text);
          if (token.cancelled) return;
          const audio = await window.api.exportBook.synthChapter({
            chunks,
            voice,
          });
          if (token.cancelled) return;
          await window.api.exportBook.writeChapter({
            bookDir,
            filename: ch.filename,
            audio,
            tags: {
              title: ch.title,
              album: title,
              artist: author,
              track: ch.number,
              total,
              coverDataUrl: record.cover || null,
            },
          });
          result.written++;
        } catch (err) {
          result.failed.push({
            title: ch.title,
            error: (err && err.message) || String(err),
          });
        } finally {
          done++;
          report(ch.title);
        }
      });

      result.cancelled = token.cancelled;
      return result;
    } finally {
      try {
        book.destroy();
      } catch (_) {}
    }
  }

  window.AudiobookExport = { run, chunkText, sanitizeName, pad, buildTitleMap };
})();

(function () {
  const modal = document.getElementById("export-modal");
  if (!modal) return;
  const nameEl = document.getElementById("export-book-name");
  const voiceSel = document.getElementById("export-voice");
  const progressEl = document.getElementById("export-progress");
  const barEl = document.getElementById("export-bar");
  const statusEl = document.getElementById("export-status");
  const startBtn = document.getElementById("export-start");
  const closeBtn = document.getElementById("export-close");

  let current = null;
  let token = null;
  let running = false;
  let voicesLoaded = false;

  async function loadVoices() {
    if (voicesLoaded) return;
    let voices = [];
    try {
      voices = await window.api.tts.voices("edge");
    } catch (_) {
      voices = [];
    }
    voiceSel.innerHTML = "";
    for (const v of voices) {
      const opt = document.createElement("option");
      opt.value = v.id;
      opt.textContent = v.name;
      if (v.id === "en-US-AvaNeural") opt.selected = true;
      voiceSel.appendChild(opt);
    }
    voicesLoaded = true;
  }

  function reset() {
    running = false;
    token = null;
    progressEl.classList.add("hidden");
    barEl.style.width = "0%";
    statusEl.textContent = "Preparing…";
    startBtn.disabled = false;
    startBtn.textContent = "Choose folder & export";
    closeBtn.textContent = "Close";
    voiceSel.disabled = false;
  }

  function open(record) {
    current = record;
    reset();
    nameEl.textContent = `${record.title}${record.author ? " — " + record.author : ""}`;
    modal.classList.remove("hidden");
    loadVoices();
  }

  function close() {
    if (running) {
      if (token) token.cancelled = true;
      statusEl.textContent = "Cancelling after the current chapters finish…";
      return;
    }
    modal.classList.add("hidden");
    current = null;
  }

  function onProgress(p) {
    progressEl.classList.remove("hidden");
    if (p.phase === "scan") {
      barEl.style.width = "0%";
      statusEl.textContent = `Scanning chapters… (${p.scanned}/${p.scanTotal})`;
      return;
    }
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    barEl.style.width = `${pct}%`;
    const bits = [`${p.done}/${p.total} chapters`];
    if (p.written) bits.push(`${p.written} written`);
    if (p.skipped) bits.push(`${p.skipped} skipped`);
    if (p.failed) bits.push(`${p.failed} failed`);
    statusEl.textContent = `${bits.join(" · ")}${p.current ? " — " + p.current : ""}`;
  }

  async function start() {
    if (running || !current) return;

    if (!(await window.api.exportBook.online())) {
      alert(
        "Edge-TTS needs an internet connection, and you appear to be offline.\n\nConnect and try again.",
      );
      return;
    }
    const baseDir = await window.api.exportBook.chooseDir();
    if (!baseDir) return;

    running = true;
    token = { cancelled: false };
    startBtn.disabled = true;
    voiceSel.disabled = true;
    startBtn.textContent = "Exporting…";
    progressEl.classList.remove("hidden");
    statusEl.textContent = "Scanning chapters…";

    let res = null,
      err = null;
    try {
      res = await window.AudiobookExport.run(current, {
        baseDir,
        voice: voiceSel.value,
        onProgress,
        token,
      });
    } catch (e) {
      err = e;
    }

    running = false;
    startBtn.textContent = "Export again";
    startBtn.disabled = false;
    voiceSel.disabled = false;

    if (err) {
      statusEl.textContent = `Export failed: ${(err && err.message) || err}`;
      return;
    }
    barEl.style.width = "100%";
    const parts = [];
    if (res.written) parts.push(`${res.written} written`);
    if (res.skipped) parts.push(`${res.skipped} already present`);
    if (res.failed.length) parts.push(`${res.failed.length} failed`);
    if (!res.total) parts.push("no readable chapters found");
    const head = res.cancelled ? "Cancelled" : "Done";
    statusEl.textContent = `${head} — ${parts.join(", ") || "nothing to do"}${res.bookDir ? `. Saved to ${res.bookDir}` : ""}`;
    if (res.failed.length) console.warn("Export failures:", res.failed);
  }

  startBtn.addEventListener("click", start);
  closeBtn.addEventListener("click", close);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) close();
  });

  window.AudiobookExport.openModal = open;
})();
