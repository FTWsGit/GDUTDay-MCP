export function extractBalancedJson(text: string, startIndex: number): string | null {
  if (startIndex < 0 || startIndex >= text.length) return null;

  let i = startIndex;
  while (i < text.length && text[i] !== "[" && text[i] !== "{") {
    if (text[i] === ";") return null;
    i++;
  }
  if (i >= text.length) return null;

  const open = text[i];
  const close = open === "[" ? "]" : "}";
  const start = i;
  let depth = 0;
  let inString = false;
  let escaped = false;

  while (i < text.length) {
    const c = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (c === "\\") {
        escaped = true;
      } else if (c === "\"") {
        inString = false;
      }
    } else if (c === "\"") {
      inString = true;
    } else if (c === "[" || c === "{") {
      depth++;
    } else if (c === "]" || c === "}") {
      depth--;
      if (depth === 0) {
        return c === close ? text.slice(start, i + 1) : null;
      }
      if (depth < 0) return null;
    }
    i++;
  }
  return null;
}

export function extractJsonAfter(text: string, marker: string): unknown {
  const idx = text.indexOf(marker);
  if (idx < 0) return null;
  const slice = extractBalancedJson(text, idx + marker.length);
  if (!slice) return null;
  try {
    return JSON.parse(slice);
  } catch {
    return null;
  }
}

export function extractArrayAfter(text: string, marker: string): unknown[] | null {
  const parsed = extractJsonAfter(text, marker);
  return Array.isArray(parsed) ? parsed : null;
}

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  const named: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": "\"",
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
  };
  return input
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/gi, (m) => named[m.toLowerCase()] ?? m)
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    })
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}
