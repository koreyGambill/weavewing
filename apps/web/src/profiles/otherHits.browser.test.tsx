import { type Profile, ProfileId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { useOtherHits } from "./otherHits";

const personal: Profile = {
  id: ProfileId.make("personal"),
  name: "Personal",
  symbol: "home",
  color: "emerald",
  first: false,
};

function Line(props: {
  readonly query: string;
  readonly hits: ReadonlyArray<string>;
  /** Which computers have not answered. */
  readonly awaits: "nobody" | "a linked one" | "home";
}) {
  const shown = useOtherHits(
    props.query,
    { isPending: props.awaits !== "nobody", awaitsHome: props.awaits === "home" },
    { [personal.id]: props.hits },
  )(personal);
  return (
    <p>{shown ? `${shown.count}: ${props.hits.filter(shown.includes).join(" ")}` : "no line"}</p>
  );
}

it("leaves a slow linked computer out after three seconds, for good", async () => {
  await using screen = await render(<Line query="harbor" hits={["a"]} awaits="a linked one" />);
  await expect.element(screen.getByText("looking: ")).toBeVisible();
  await expect.element(screen.getByText("1: a"), { timeout: 5_000 }).toBeVisible();
  await screen.rerender(<Line query="harbor" hits={["a", "late"]} awaits="nobody" />);
  await expect.element(screen.getByText("1: a", { exact: true })).toBeVisible();
  await screen.rerender(<Line query="harbors" hits={["a", "late"]} awaits="nobody" />);
  await expect.element(screen.getByText("2: a late")).toBeVisible();
});

it("goes on looking while the computer that knows the profiles has not answered", async () => {
  const both = (home: "home" | "nobody", hits: ReadonlyArray<string>) => (
    <>
      <Line query="harbor" hits={hits} awaits={home} />
      <Line query="harbor" hits={["linked"]} awaits="a linked one" />
    </>
  );
  await using screen = await render(both("home", ["a"]));
  // The other line shows that the time for leaving a computer out is over.
  await expect.element(screen.getByText("1: linked"), { timeout: 5_000 }).toBeVisible();
  await expect.element(screen.getByText("looking: ")).toBeVisible();
  await screen.rerender(both("nobody", ["a", "b"]));
  await expect.element(screen.getByText("2: a b")).toBeVisible();
});
