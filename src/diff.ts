// What changed between two texts, line by line, for showing a recipe's change (the terminal and the window).

export type DiffLine = { kind: "same" | "added" | "removed"; text: string };

export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\n$/, "").split("\n");
  const b = after.replace(/\n$/, "").split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  const middle: DiffLine[] = [];
  if (x.length * y.length > 4_000_000) {
    // two texts with nothing in common: a longest common part would take too much memory
    middle.push(
      ...x.map((text) => ({ kind: "removed", text }) as const),
      ...y.map((text) => ({ kind: "added", text }) as const),
    );
  } else {
    // the longest common subsequence, from the end
    const width = y.length + 1;
    const length = new Uint32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--)
        length[i * width + j] =
          x[i] === y[j]
            ? length[(i + 1) * width + j + 1]! + 1
            : Math.max(length[(i + 1) * width + j]!, length[i * width + j + 1]!);
    for (let i = 0, j = 0; i < x.length || j < y.length;) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        middle.push({ kind: "same", text: x[i]! });
        i++;
        j++;
      } else if (j >= y.length || (i < x.length && length[(i + 1) * width + j]! >= length[i * width + j + 1]!))
        middle.push({ kind: "removed", text: x[i++]! });
      else middle.push({ kind: "added", text: y[j++]! });
    }
  }
  const same = (text: string) => ({ kind: "same", text }) as const;
  return [...a.slice(0, start).map(same), ...middle, ...a.slice(a.length - end).map(same)];
}

/** Only the changes and the lines around them; a gap in between is `undefined`. */
export function around(lines: DiffLine[], context = 3): (DiffLine | undefined)[] {
  const near = lines.map((_, i) =>
    lines.slice(Math.max(0, i - context), i + context + 1).some((l) => l.kind !== "same"),
  );
  const shown: (DiffLine | undefined)[] = [];
  lines.forEach((line, i) => {
    if (near[i]) shown.push(line);
    else if (shown.at(-1) !== undefined) shown.push(undefined);
  });
  if (shown.at(-1) === undefined) shown.pop();
  return shown;
}
