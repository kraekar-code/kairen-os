/** A line of a diff: kept by both texts, or only in the one before or after. */
export interface DiffLine {
  kind: "same" | "added" | "removed";
  text: string;
}

/** Beyond this many line pairs, the diff shows the changed lines removed then added rather than compute a longest common subsequence. */
const DIFF_LIMIT = 4_000_000;

/** A line-by-line diff of `before` into `after`: the lines both keep, and those removed and added, in reading order. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const head = a.slice(0, start).map((text): DiffLine => ({ kind: "same", text }));
  const tail = a.slice(a.length - end).map((text): DiffLine => ({ kind: "same", text }));
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  if (x.length * y.length > DIFF_LIMIT) {
    return [...head, ...x.map((text): DiffLine => ({ kind: "removed", text })), ...y.map((text): DiffLine => ({ kind: "added", text })), ...tail];
  }
  // lengths[i][j]: the longest common subsequence of x[i..] and y[j..].
  const lengths = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i -= 1) {
    for (let j = y.length - 1; j >= 0; j -= 1) {
      lengths[i][j] = x[i] === y[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      middle.push({ kind: "same", text: x[i] });
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      middle.push({ kind: "removed", text: x[i] });
      i += 1;
    } else {
      middle.push({ kind: "added", text: y[j] });
      j += 1;
    }
  }
  for (; i < x.length; i += 1) middle.push({ kind: "removed", text: x[i] });
  for (; j < y.length; j += 1) middle.push({ kind: "added", text: y[j] });
  return [...head, ...middle, ...tail];
}
