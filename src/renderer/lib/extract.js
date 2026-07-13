(function () {
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT"]);

  function buildPieces(doc) {
    const pieces = [];
    let combined = "";
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim())
          return NodeFilter.FILTER_REJECT;
        if (node.parentNode && SKIP.has(node.parentNode.nodeName))
          return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let node;
    while ((node = walker.nextNode())) {
      if (combined.length) combined += "\n";
      const start = combined.length;
      combined += node.nodeValue;
      pieces.push({ node, start, end: combined.length });
    }
    return { combined, pieces };
  }

  function pointForOffset(pieces, offset) {
    for (const p of pieces) {
      if (offset <= p.end) {
        const local = Math.max(
          0,
          Math.min(offset - p.start, p.node.nodeValue.length),
        );
        return { node: p.node, offset: local };
      }
    }
    const last = pieces[pieces.length - 1];
    return last
      ? { node: last.node, offset: last.node.nodeValue.length }
      : null;
  }

  function rangeFromCombined(doc, pieces, start, end) {
    const a = pointForOffset(pieces, start);
    const b = pointForOffset(pieces, end);
    if (!a || !b) return null;
    try {
      const range = doc.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      return range;
    } catch (_) {
      return null;
    }
  }

  function extractSentences(doc) {
    const { combined, pieces } = buildPieces(doc);
    if (!pieces.length) return [];

    const out = [];
    for (const s of window.segmentSentences(combined)) {
      const raw = s.text;
      const leading = raw.length - raw.trimStart().length;
      const text = raw.trim();
      if (!text) continue;

      const base = s.start + leading;
      const range = rangeFromCombined(doc, pieces, base, base + text.length);
      if (!range) continue;

      out.push({
        text,
        range,
        wordRange: (a, b) => rangeFromCombined(doc, pieces, base + a, base + b),
      });
    }
    return out;
  }

  window.extractSentences = extractSentences;
})();
