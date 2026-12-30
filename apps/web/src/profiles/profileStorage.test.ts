import { expect, it } from "vite-plus/test";

import { readStored, writeStored } from "./profileStorage";

const refuse = () => {
  throw new DOMException("Refused", "SecurityError");
};

it.each([
  { when: "asked for it", storage: refuse },
  {
    when: "used",
    storage: () => ({ getItem: refuse, setItem: refuse, removeItem: refuse }) as unknown as Storage,
  },
])("goes on when the browser refuses its storage as it is $when", ({ storage }) => {
  expect(readStored(storage, "key")).toBeNull();
  expect(() => writeStored(storage, "key", "value")).not.toThrow();
  expect(() => writeStored(storage, "key", null)).not.toThrow();
});
