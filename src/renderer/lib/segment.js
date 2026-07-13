(function () {
  let segmenter = null;
  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
  }

  function segmentSentences(text) {
    if (!text) return [];

    if (segmenter) {
      const out = [];
      for (const part of segmenter.segment(text)) {
        if (part.segment.trim()) {
          out.push({
            text: part.segment,
            start: part.index,
            end: part.index + part.segment.length,
          });
        }
      }
      return out;
    }

    const out = [];
    const re = /[^.!?]*[.!?]+[\s]*|[^.!?]+$/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0].trim())
        out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
    }
    return out;
  }

  window.segmentSentences = segmentSentences;
})();
