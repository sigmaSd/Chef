import { join } from "node:path";
import { defineRecipe, download, fetchAndExtract, github } from "chef";

const repo = "zaproxy/zaproxy";

export default defineRecipe({
  name: "zaproxy",
  description: "ZAP, a security scanner for websites (needs Java 17 or later)",
  ...github.project(repo),
  bin: { zaproxy: "zap.sh" },
  platforms: ["linux-x64", "linux-arm64"],
  // not the weekly builds, w2026-01-01
  versions: async (options) => (await github.releases(repo, options)).filter((tag) => /^v\d/.test(tag)),
  changelog: (version) => `https://www.zaproxy.org/docs/desktop/releases/${version.replace("v", "")}/`,
  build: async ({ version, out }) => {
    await fetchAndExtract(github.asset(repo, version, `ZAP_${version.replace("v", "")}_Linux.tar.gz`), out, {
      strip: 1,
    });
    await download(
      `https://raw.githubusercontent.com/${repo}/v2.17.1/zap/src/main/resources/resource/zap512x512.png`,
      join(out, "zap.png"),
    );
  },
  desktop: {
    id: "org-zaproxy-zap-ZAP",
    name: "ZAP",
    comment: "Security scanner for websites",
    categories: ["Development", "Security"],
    icon: "zap.png",
  },
});
