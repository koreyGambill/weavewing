import { create } from "zustand";
import { persist } from "zustand/middleware";

/** What the user began to write, by channel, or by channel and the post it answers. */
export const useChannelDrafts = create(
  persist<{ drafts: Readonly<Record<string, string>> }>(() => ({ drafts: {} }), {
    name: "weave:channel-drafts:v1",
  }),
);

/** Changes one draft. An empty one is dropped. */
export const changeChannelDraft = (key: string, change: (draft: string) => string) =>
  useChannelDrafts.setState(({ drafts: { [key]: draft = "", ...others } }) => {
    const next = change(draft);
    return { drafts: next === "" ? others : { ...others, [key]: next } };
  });
