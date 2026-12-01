import { review } from "./review.mjs";
import { openStore } from "./store.mjs";

export async function prepare(options = {}) {
  return review(options, "prepare");
}

export async function restore({ requestId, reply, dataDirectory }) {
  if (typeof reply !== "string") throw new TypeError("reply must be a string.");
  const store = openStore(dataDirectory);
  try {
    return store.restore(requestId, reply);
  } finally {
    store.close();
  }
}
