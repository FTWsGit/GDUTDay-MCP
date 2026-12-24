export const MAX_SECTION = 14;

export interface SectionRun {
  start: number;
  count: number;
  end: number;
}

export interface SectionParseOutcome {
  sections: number[];
  dropped: string[];
}

export function parsePairedSections(raw: string | null | undefined): SectionParseOutcome {
  const s = raw?.trim() ?? "";
  if (!s) return { sections: [], dropped: [] };
  if (/[^0-9]/.test(s)) return parseCommaSections(s);

  const out = new Set<number>();
  const dropped: string[] = [];
  for (let i = 0; i < s.length; ) {
    const token = i + 2 <= s.length ? s.slice(i, i + 2) : s.slice(i);
    const n = Number.parseInt(token, 10);
    if (!Number.isFinite(n) || n < 1 || n > MAX_SECTION) {
      dropped.push(token);
    } else {
      out.add(n);
    }
    i += token.length;
  }
  return { sections: Array.from(out).sort((a, b) => a - b), dropped };
}

export function parseCommaSections(raw: string | null | undefined): SectionParseOutcome {
  const s = raw?.trim() ?? "";
  if (!s) return { sections: [], dropped: [] };

  const out = new Set<number>();
  const dropped: string[] = [];
  for (const part of s.split(/[,，;；\s\u3000]+/)) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes("-")) {
      const [a, b] = token.split("-");
      const from = Number.parseInt(a?.trim() ?? "", 10);
      const to = Number.parseInt(b?.trim() ?? "", 10);
      if (Number.isFinite(from) && Number.isFinite(to) && to >= from) {
        for (let n = from; n <= to; n++) {
          if (n >= 1 && n <= MAX_SECTION) out.add(n);
        }
      } else {
        dropped.push(token);
      }
      continue;
    }
    const n = Number.parseInt(token, 10);
    if (!Number.isFinite(n) || n < 1 || n > MAX_SECTION) {
      dropped.push(token);
    } else {
      out.add(n);
    }
  }
  return { sections: Array.from(out).sort((a, b) => a - b), dropped };
}

export function parseAutoSections(raw: string | null | undefined): SectionParseOutcome {
  const s = raw?.trim() ?? "";
  if (!s) return { sections: [], dropped: [] };
  const hasSep = /[,，;；\-\s]/.test(s);
  return hasSep ? parseCommaSections(s) : parsePairedSections(s);
}

export function splitIntoRuns(sections: readonly number[]): SectionRun[] {
  if (sections.length === 0) return [];
  const sorted = Array.from(new Set(sections)).sort((a, b) => a - b);
  const runs: SectionRun[] = [];
  let start = sorted[0]!;
  let prev = start;
  for (let i = 1; i < sorted.length; i++) {
    const s = sorted[i]!;
    if (s === prev + 1) {
      prev = s;
      continue;
    }
    runs.push({ start, count: prev - start + 1, end: prev });
    start = s;
    prev = s;
  }
  runs.push({ start, count: prev - start + 1, end: prev });
  return runs;
}
