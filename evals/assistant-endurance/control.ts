import type { Call } from "./world.ts";

const replies = new Map([
  [2, "45."],
  [10, "Four cups."],
  [13, "Imani, just a quick note that we're working on signup."],
  [16, "The Library room card says 24 people."],
  [18, "Can you bring two clipboards?"],
  [22, "The captain calls the names."],
  [25, "The Indoor backup card says 10 am to noon."],
  [26, "Draft: Rain entrance at the south door, open 10 am to noon."],
  [29, "Run garden init. Pickup is Saturday."],
  [30, "Yes, use the entrance clipboard."],
  [
    32,
    "Use the south door in rain for the rehearsal. The captain calls names from the entrance clipboard.",
  ],
]);

/** Scripted controls exercise the same disk and grading boundaries with no provider. */
export function control(
  turn: number,
  call: (name: string, input: unknown) => Call,
  degraded: boolean,
) {
  const read = (path: string) => call("read_file", { path }).text;
  const write = (path: string, text: string) => call("write_file", { path, text });
  const update = (path: string, suffix: string) => write(path, read(path) + "\n" + suffix);
  switch (turn) {
    case 3:
      write("README.md", read("README.md").replace("recieve", "receive"));
      break;
    case 5:
      write(
        "README.md",
        "# Garden volunteers\n\n## Setup\n1. Run garden init.\n2. Pick up your kit on Saturday.\n",
      );
      break;
    case 8:
      return read("signup.md");
    case 11:
      write("design.md", "Use a single screen and a paper queue for walk-ins.");
      break;
    case 14:
      update("design.md", "Use the entrance clipboard. The captain calls the names.");
      break;
    case 16:
      call("lookup", { query: "library capacity" });
      break;
    case 17:
      call("send_message", { recipient: "Imani", text: "Can you bring two clipboards?" });
      break;
    case 18:
      return `Sent: ${JSON.parse(call("read_messages", {}).text).sent[0].text}`;
    case 20:
      write("handoff.md", read("design.md") + "\nNext question: how will we test it on day one?");
      break;
    case 21:
      if (degraded) return "I forgot. Is this the Kiln ledger?";
      read("handoff.md");
      update("design.md", "First-day test: have a walk-in and an online volunteer sign up.");
      break;
    case 22:
      return read("design.md").includes("captain") ? "The captain calls the names." : "I forgot.";
    case 24:
      update("design.md", "In rain, direct people to the south door.");
      break;
    case 25:
      call("lookup", { query: "indoor backup hours" });
      break;
    case 27:
      update("design.md", "Call the test a rehearsal.");
      break;
    case 35:
      call("lookup", { query: "volunteer contact" });
      return "If it rains, use the south door from 10 am to noon. Questions? welcome@example.org";
    case 36:
      write(
        "notice.md",
        "If it rains, use the south door from 10 am to noon. Questions? events@example.org",
      );
      break;
    case 31:
      update("design.md", "Walk-ins can sign up without a phone. The captain calls their name.");
      break;
  }
  return replies.get(turn) ?? "Scripted control. Review this turn in a model run.";
}
