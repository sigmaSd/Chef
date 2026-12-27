import { defineRecipe, fetchAndExtract, github, pick } from "chef";

export default defineRecipe({
  name: "mitmproxy",
  description: "Interactive HTTPS proxy for intercepting and debugging HTTP(S) traffic",
  ...github.project("mitmproxy/mitmproxy"),
  bin: ["mitmproxy", "mitmdump", "mitmweb"],
  platforms: ["linux-x64", "linux-arm64"],
  build: async ({ version, platform, out }) => {
    const number = version.replace("v", "");
    const cpu = pick(platform, { "linux-x64": "x86_64", "linux-arm64": "aarch64" });
    await fetchAndExtract(`https://downloads.mitmproxy.org/${number}/mitmproxy-${number}-linux-${cpu}.tar.gz`, out);
  },
});
