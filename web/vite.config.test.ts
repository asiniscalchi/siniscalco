// @vitest-environment node
import { createServer as createHttpServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { createServer } from "vite";
import { expect, test } from "vitest";

import viteConfig from "./vite.config";

test("dev proxy forwards the browser's Host so it still matches Origin", async () => {
  let received: IncomingHttpHeaders = {};
  const backend = createHttpServer((request, response) => {
    received = request.headers;
    response.end("ok");
  });
  await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
  const target = `http://127.0.0.1:${(backend.address() as AddressInfo).port}`;

  const proxy = viteConfig.server?.proxy?.["/api"];
  const vite = await createServer({
    configFile: false,
    logLevel: "silent",
    server: {
      host: "127.0.0.1",
      port: 0,
      proxy: { "/api": typeof proxy === "object" ? { ...proxy, target } : target },
    },
  });

  try {
    await vite.listen();
    const { port } = vite.httpServer!.address() as AddressInfo;
    const origin = `http://127.0.0.1:${port}`;

    await fetch(`${origin}/api/graphql`, { method: "POST", headers: { origin } });

    expect(received.origin).toBe(origin);
    expect(received.host).toBe(`127.0.0.1:${port}`);
  } finally {
    await vite.close();
    backend.close();
  }
});
