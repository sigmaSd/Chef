// A stand-in for the recipes' site: an index and recipes in memory, on a local port. The app reads it from outside the
// sandbox, so being local doesn't stop it.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sha256 } from "../src/store.ts";

export class FakeSite {
  #server: Server;
  #texts = new Map<string, string>();
  recipes: Record<string, unknown>[] = [];

  constructor() {
    this.#server = createServer((request, response) => {
      const text =
        request.url === "/index.json" ? JSON.stringify({ recipes: this.recipes }) : this.#texts.get(request.url!);
      response.statusCode = text === undefined ? 404 : 200;
      response.end(text);
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}/`;
  }

  /** Publishes a recipe, over the one of that name. */
  publish(name: string, text: string, more: Record<string, unknown> = {}): string {
    const hash = sha256(text);
    this.#texts.set(`/recipes/${name}/${hash}.ts`, text);
    this.recipes = [...this.recipes.filter((r) => r.name !== name), { name, hash, author: "someone", ...more }];
    return hash;
  }

  /** Serves another text than the one announced. */
  tamper(name: string, hash: string, text: string): void {
    this.#texts.set(`/recipes/${name}/${hash}.ts`, text);
  }

  stop(): void {
    this.#server.close();
  }
}
