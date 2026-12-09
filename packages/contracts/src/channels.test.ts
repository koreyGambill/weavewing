import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { ChannelDispatchInput } from "./channels.ts";

const decode = Schema.decodeUnknownOption(ChannelDispatchInput);
const create = (guidance: string) => ({
  type: "channel.create",
  name: "Builds",
  settings: {
    unreadDot: "list-only",
    notify: "never",
    historyDays: 90,
    raiseBell: false,
    mustAcknowledge: false,
    guidance,
  },
});

it("trims bounded guidance and refuses controls even at the edges", () => {
  expect(Option.getOrThrow(decode(create("  Post finished builds here.  ")))).toMatchObject({
    settings: { guidance: "Post finished builds here." },
  });
  for (const invalid of ["", " ", "x".repeat(281), "line\n", "\tline", "a\u0000b", "a\u2028b"]) {
    expect(Option.isNone(decode(create(invalid)))).toBe(true);
  }
});
