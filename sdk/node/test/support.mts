import { FreeNutClient } from "../src/index.mts";
import { FakeFreeNut } from "./fake-freenut.mts";

export const TOKEN = "test-token-abc123";

/** Start a fake app, point a client at it, and always shut the server down. */
export async function withClient<T>(
  work: (client: FreeNutClient, fake: FakeFreeNut) => Promise<T>,
): Promise<T> {
  const fake = await new FakeFreeNut().start();
  try {
    const client = new FreeNutClient({
      token: TOKEN,
      port: fake.port,
      timeoutMs: 5_000,
      env: {},
    });
    return await work(client, fake);
  } finally {
    await fake.stop();
  }
}
