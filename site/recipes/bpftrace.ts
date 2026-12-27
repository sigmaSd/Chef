import { chmodSync } from "node:fs";
import { join } from "node:path";
import { defineRecipe, download, github, pick } from "chef";

const repo = "bpftrace/bpftrace";

export default defineRecipe({
  name: "bpftrace",
  description: "High-level tracing language for Linux eBPF",
  ...github.project(repo),
  bin: ["bpftrace"],
  platforms: ["linux-x64", "linux-arm64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, { "linux-x64": "bpftrace-x86_64", "linux-arm64": "bpftrace-aarch64" });
    await download(github.asset(repo, version, file), join(out, "bpftrace"));
    chmodSync(join(out, "bpftrace"), 0o755);
  },
});
