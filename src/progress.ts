// How a download's progress crosses the sandbox: a line of the recipe's log (download.ts writes it, engine.ts reads it).

export const PROGRESS = "\u0001chef-progress ";

export type Progress = { done: number; total: number };

/** The progress a log line carries, if it is one. */
export function readProgress(line: string): Progress | undefined {
  const m = line.startsWith(PROGRESS) && line.slice(PROGRESS.length).match(/^(\d{1,15})\/(\d{1,15})$/);
  return m ? { done: Number(m[1]), total: Number(m[2]) } : undefined;
}
