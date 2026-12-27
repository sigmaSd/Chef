import { defineRecipe, fetchAndExtract, github, pick } from "chef";

const repo = "wild-linker/wild";

export default defineRecipe({
  name: "wild",
  description: "A very fast linker for Linux",
  ...github.project(repo),
  bin: ["wild"],
  platforms: ["linux-x64", "linux-arm64"],
  build: async ({ version, platform, out }) => {
    const file = pick(platform, {
      "linux-x64": `wild-linker-${version}-x86_64-unknown-linux-musl.tar.gz`,
      "linux-arm64": `wild-linker-${version}-aarch64-unknown-linux-musl.tar.gz`,
    });
    await fetchAndExtract(github.asset(repo, version, file), out, { strip: 1 });
  },
});
