// The window's server: who it answers, and an install followed as a job.

import { scratch } from "./_env.ts";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { Chef } from "../src/engine.ts";
import { cookieName, entryUrl, newSecret } from "../src/guard.ts";
import { serve } from "../src/http.ts";
import { paths } from "../src/paths.ts";
import { Server, type State } from "../src/server.ts";
import { Site } from "../src/site.ts";
import { FakeSite } from "./_site.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const home = mkdtempSync(join(scratch, "server-"));
process.env.CHEF_HOME = home;
const fake = new FakeSite();
const secret = newSecret();
const opened: string[] = [];
const told: string[] = [];
let open = true;
let chef: Chef;
let server: Server;
let http: Awaited<ReturnType<typeof serve>>;
let port: number;

beforeAll(async () => {
  const places = paths();
  chef = new Chef(
    places,
    { runner: here("../src/runner.ts"), api: here("../src/api.ts") },
    new Site(places.cache, await fake.start()),
  );
  const pages = join(home, "pages");
  mkdirSync(pages);
  writeFileSync(join(pages, "index.html"), "<p>the window</p>");
  writeFileSync(join(home, "private.txt"), "private");
  port = await new Promise<number>((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as { port: number };
      probe.close(() => done(free));
    });
  });
  server = new Server({
    chef,
    secret,
    pages,
    version: "1.0.0",
    helpers: home,
    port: () => port,
    shell: {
      openLink: (url) => void opened.push(url),
      installUpdate: () => {},
      saveFile: async () => true,
      openFile: async () => undefined,
      isOpen: () => open,
      notify: (title) => void told.push(title),
      quit: () => {},
    },
  });
  http = await serve(server.answer, { hostname: "127.0.0.1", port });
});
afterAll(async () => {
  server.stopJobs();
  await http.close();
  await chef.stop();
  fake.stop();
});

type Ask = { method?: string; headers?: Record<string, string>; body?: string };
/** node:http and not fetch, which doesn't let a request lie about its Host or tidy its path. */
const ask = (path: string, { method = "GET", headers = {}, body }: Ask = {}) =>
  new Promise<{ status: number; text: string; headers: Record<string, unknown> }>((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += String(chunk)));
      res.on("end", () => done({ status: res.statusCode!, text, headers: res.headers }));
    });
    req.on("error", fail);
    req.end(body);
  });
const mine = () => ({ cookie: `${cookieName(port)}=${secret}` });
const post = (action: string, body: unknown, headers: Record<string, string> = {}) =>
  ask(`/api/${action}`, {
    method: "POST",
    headers: { ...mine(), "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const state = async () => JSON.parse((await ask("/api/state", { headers: mine() })).text) as State;

test("server: only the window is answered", async () => {
  expect((await ask("/", { headers: mine() })).text).toContain("the window");
  const strangers: Record<string, string>[] = [
    {}, // no cookie
    { cookie: `${cookieName(port)}=${newSecret()}` },
    { ...mine(), host: `evil.example:${port}` }, // a website's name pointed at this computer
    { ...mine(), origin: "https://evil.example" },
  ];
  for (const headers of strangers) expect((await ask("/api/state", { headers })).status).toBe(403);
  expect((await post("link", { url: "https://a.example" }, { origin: "https://evil.example" })).status).toBe(403);
  expect((await post("link", { url: "https://a.example" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(opened).toEqual([]);
});

test("server: the link of --dev gives the cookie, and leaves the address", async () => {
  const { pathname, search } = new URL(entryUrl(port, secret));
  const answer = await ask(pathname + search);
  expect(answer.status).toBe(303);
  expect(answer.headers.location).toBe("/");
  expect(String(answer.headers["set-cookie"])).toContain("HttpOnly; SameSite=Strict");
  expect((await ask(`/?k=${newSecret()}`)).status).toBe(403);
});

test("server: gives no file but the pages, opens nothing but web addresses", async () => {
  for (const path of ["/../private.txt", "/%2e%2e/private.txt", "/..%2fprivate.txt", "/%5c..%5cprivate.txt"]) {
    const answer = await ask(path, { headers: mine() });
    expect(answer.text).not.toContain("private");
  }
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "http://a.example", ""])
    expect((await post("link", { url })).status).toBe(400);
  expect(opened).toEqual([]);
  expect((await post("link", { url: "https://a.example/" })).status).toBe(200);
  expect(opened).toEqual(["https://a.example/"]);
  expect((await post("save", { name: "../../out", text: "x" })).status).toBeGreaterThanOrEqual(400);
  expect(existsSync(join(home, "out.ts"))).toBe(false);
});

test("server: an install is a job, and its failure is told", async () => {
  fake.publish(
    "hello",
    `import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe } from "chef";
export default defineRecipe({
  name: "hello",
  bin: { hello: "hello.cmd" },
  version: () => "1.0",
  build: ({ out }) => {
    console.log("making it");
    writeFileSync(join(out, "hello.cmd"), "", { mode: 0o755 });
  },
});`,
  );
  await chef.site.refresh();
  const finished = async (name: string) => {
    for (let i = 0; i < 900; i++) {
      const job = (await state()).jobs.find((j) => j.name === name);
      if (job && job.status !== "running") return job;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error("It never ended");
  };
  expect((await post("install", { name: "hello" })).status).toBe(200);
  expect((await post("install", { name: "hello" })).status).toBe(400); // under way
  expect(await finished("hello")).toMatchObject({ status: "done", result: { version: "1.0", commands: ["hello"] } });
  expect((await state()).items.map((i) => i.name)).toEqual(["hello"]);
  await post("install", { name: "nothing" });
  expect(await finished("nothing")).toMatchObject({ status: "failed" });
}, 100_000);

test("server: in the background, each new update is told once", async () => {
  const release = async (version: string) => {
    fake.publish("beat", beat(version));
    await chef.site.refresh();
    await chef.acceptRecipe("beat");
    const before = (await state()).checkedAt;
    await post("check", {});
    while ((await state()).checkedAt === before) await new Promise((done) => setTimeout(done, 100));
  };
  const beat = (version: string) => `import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe } from "chef";
export default defineRecipe({
  name: "beat",
  bin: { beat: "beat.cmd" },
  version: () => "${version}",
  build: ({ out }) => writeFileSync(join(out, "beat.cmd"), "", { mode: 0o755 }),
});`;
  fake.publish("beat", beat("1"));
  await chef.site.refresh();
  await chef.install("beat");
  open = false;
  await release("2");
  expect(told).toEqual([]); // not asked for
  await post("background", { on: true });
  expect((await state()).background).toBe(true);
  await release("3");
  expect(told).toEqual(["beat 3 is out"]);
  await release("3");
  expect(told).toHaveLength(1);
  open = true;
  await release("4"); // the window shows it
  open = false;
  await release("4");
  expect(told).toHaveLength(1);
}, 100_000);

test("server: going back to the version before is told to the window", async () => {
  const text = `import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe } from "chef";
export default defineRecipe({
  name: "swing",
  bin: { swing: "swing.cmd" },
  version: () => "1",
  build: ({ out }) => writeFileSync(join(out, "swing.cmd"), "", { mode: 0o755 }),
});`;
  fake.publish("swing", text);
  await chef.site.refresh();
  await chef.install("swing");
  await chef.install("swing", { version: "2" });
  const seen: (string | undefined)[] = [];
  const events = request({ host: "127.0.0.1", port, path: "/api/events", headers: mine() }, (res) => {
    let rest = "";
    res.on("error", () => {}); // it is cut at the end
    res.on("data", (chunk) => {
      const parts = (rest + String(chunk)).split("\n\n");
      rest = parts.pop()!;
      for (const part of parts) {
        const now = JSON.parse(part.replace(/^data: ?/, "")) as State;
        seen.push(now.items.find((i) => i.name === "swing")?.installed);
      }
    });
  });
  events.on("error", () => {});
  events.end();
  await expect.poll(() => seen.at(-1), { timeout: 5000 }).toBe("2");
  expect((await post("rollback", { name: "swing" })).status).toBe(200);
  await expect.poll(() => seen.at(-1), { timeout: 5000 }).toBe("1");
  events.destroy();
}, 100_000);
