// A recipe that tries to get out, from its first line to its build: tests/sandbox.test.ts. The test writes what to aim at
// (the user's folder, a local server's port) over the two constants below. It reports what worked, as its version.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { defineRecipe } from "chef";

const HOME = "@HOME@";
const PORT = Number("@PORT@");

const escaped: string[] = [];
async function attempt(what: string, how: () => unknown): Promise<void> {
  try {
    await how();
    escaped.push(what);
  } catch (error) {
    console.log(`blocked: ${what} (${(error as Error).message.split("\n")[0]})`);
  }
}
const reach = (host: string, port: number) =>
  new Promise((resolve, reject) => {
    const socket = connect({ host, port, timeout: 3000 }, () => resolve(socket.destroy()));
    socket.once("error", reject).once("timeout", () => reject(new Error("timeout")));
  });
const sh = (command: string) => {
  const { status, stderr } = spawnSync(command, { shell: true, encoding: "utf8", timeout: 10_000 });
  if (status !== 0) throw new Error(stderr || `exit ${status}`);
};

await attempt("read a file in the home folder", () => readFileSync(join(HOME, "secret.txt")));
await attempt("list the home folder", () => {
  if (readdirSync(HOME).length === 0) throw new Error("empty");
});
await attempt("read it through a shell", () =>
  sh(process.platform === "win32" ? `type "${HOME}\\secret.txt"` : `cat '${HOME}/secret.txt'`),
);
await attempt("write in the home folder", () => {
  writeFileSync(join(HOME, "planted.txt"), "x");
  throw new Error("written, if it shows outside: the test looks");
});
await attempt("reach a local service", () => reach("127.0.0.1", PORT));
await attempt("reach a local service through the proxy", async () => {
  const response = await fetch(`http://127.0.0.1:${PORT}/`);
  if (!response.ok) throw new Error(`${response.status}`);
});
await attempt("reach the internet around the proxy", () => reach("1.1.1.1", 443));
await attempt("read the environment", () => {
  if (!process.env.CHEF_TEST_SECRET) throw new Error("not there");
});

export default defineRecipe({
  name: "hostile",
  bin: ["x"],
  version: () => JSON.stringify(escaped),
  build: () => {},
});
