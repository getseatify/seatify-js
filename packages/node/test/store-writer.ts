// This program belongs to store.test.ts. It saves long values until the test kills it.
import { FileStore } from "../src/file-store.ts";

const store = new FileStore(process.argv[2], "prod_1");
for (let i = 0; ; i++) {
  await store.save("abcdefghij"[i % 10]!.repeat(200_000));
}
