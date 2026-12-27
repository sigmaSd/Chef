// Where versions come from: GitHub releases and npm, for recipes (through api.ts).

const headers = { "User-Agent": "Chef-Package-Manager" };

async function json(url: string): Promise<unknown> {
  const response = await fetch(url, { headers });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return await response.json();
}

export const github = {
  /** The tag of the release GitHub calls "latest". Read from a redirect: the API allows 60 questions an hour. */
  async latest(repo: string): Promise<string | undefined> {
    const response = await fetch(`https://github.com/${repo}/releases/latest`, { headers });
    await response.body?.cancel();
    const tag = response.url.match(/\/releases\/tag\/(.+)$/)?.[1];
    if (response.ok && tag) return decodeURIComponent(tag);
    return (await github.releases(repo))[0];
  },
  /** The releases' tags, newest first, 30 a page. */
  async releases(repo: string, { page = 1 }: { page?: number } = {}): Promise<string[]> {
    const list = await json(`https://api.github.com/repos/${repo}/releases?page=${page}&per_page=30`);
    return (list as { tag_name: string }[]).map((r) => r.tag_name);
  },
  /** The names of a release's files. */
  async assets(repo: string, tag: string): Promise<string[]> {
    const release = await json(`https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
    return (release as { assets: { name: string }[] }).assets.map((a) => a.name);
  },
  /** What most recipes say of a project, to spread in one: its page, its versions and their notes. */
  project(repo: string): {
    homepage: string;
    version: () => Promise<string | undefined>;
    versions: (options: { page: number }) => Promise<string[]>;
    changelog: (version: string) => string;
  } {
    return {
      homepage: `https://github.com/${repo}`,
      version: () => github.latest(repo),
      versions: (options) => github.releases(repo, options),
      changelog: (version) => `https://github.com/${repo}/releases/tag/${encodeURIComponent(version)}`,
    };
  },
  /** What the project says it is. */
  async about(repo: string): Promise<string> {
    return ((await json(`https://api.github.com/repos/${repo}`)) as { description?: string | null }).description ?? "";
  },
  /** The address of a release's file. */
  asset(repo: string, tag: string, file: string): string {
    return `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`;
  },
};

export const npm = {
  /** A package's latest version. */
  async latest(name: string): Promise<string> {
    return ((await json(`https://registry.npmjs.org/${name}/latest`)) as { version: string }).version;
  },
};
