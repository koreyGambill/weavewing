const SCRIPT_OUTPUT_KEPT_CHARS = 1_000_000;

// Terminal control codes. Each part ends at the next code at the latest, so odd output stays cheap;
// Node's own remover looks to the end of the text for every code that is not closed.
const CONTROL_CODES =
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?|\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)?|\u001b[ -/]*[0-~]?/g;
const UNFINISHED_CODE = /(?:\u001b(?:\[[0-?]*[ -/]*|\][^\u0007\u001b\n]*|[ -/]*)|\r)$/;
/** The longest start of a code that waits for the next chunk. */
const HELD_CHARS = 64;

/** What a run printed as plain text, of which only the end is kept. */
export class ScriptOutput {
  #text = "";
  /** How many characters there ever were, also those that were dropped. */
  position = 0;

  /** One per stream, because a color code can be split between two chunks of the same stream. */
  writer(): (chunk: string) => void {
    let held = "";
    return (chunk) => {
      const raw = held + chunk;
      const tail = raw.slice(-HELD_CHARS);
      const from = UNFINISHED_CODE.exec(tail)?.index ?? tail.length;
      const open = raw.length - tail.length + from;
      held = raw.slice(open);
      this.#append(raw.slice(0, open).replace(CONTROL_CODES, "").replace(/\r\n?/g, "\n"));
    };
  }

  #append(text: string) {
    this.position += text.length;
    this.#text += text;
    // Cut only now and then, so a chatty script does not copy a megabyte for every line.
    if (this.#text.length > 2 * SCRIPT_OUTPUT_KEPT_CHARS) {
      this.#text = this.#text.slice(-SCRIPT_OUTPUT_KEPT_CHARS);
    }
  }

  end(chars: number): { readonly text: string; readonly cut: boolean } {
    const text = this.#text.slice(-chars);
    return { text, cut: this.position > text.length };
  }

  all() {
    return this.end(SCRIPT_OUTPUT_KEPT_CHARS);
  }

  /** What came after a position, or null when part of it was dropped. */
  since(position: number): { readonly text: string; readonly cut: boolean } | null {
    const added = this.position - position;
    return added > this.#text.length
      ? null
      : { text: added === 0 ? "" : this.#text.slice(-added), cut: false };
  }
}
