import type { Element, Root } from "hast";

export interface MarkdownInlineReference {
  readonly start: number;
  readonly end: number;
  readonly key: number;
}

/** Inserts UI slots into the sanitized tree and reports which passages can display them. */
export function insertMarkdownInlineReferences(
  tree: Root,
  text: string,
  references: ReadonlyArray<MarkdownInlineReference>,
): ReadonlySet<number> {
  const placed = new Set<number>();
  const bom = Number(text.startsWith("\uFEFF"));
  for (const paragraph of tree.children) {
    if (paragraph.type !== "element" || paragraph.tagName !== "p") continue;
    const first = paragraph.position?.start.offset;
    const last = paragraph.position?.end.offset;
    if (first === undefined || last === undefined) continue;
    const inParagraph = references.filter(
      ({ start, end }) => start >= first + bom && end <= last + bom,
    );
    if (inParagraph.length === 0) continue;
    paragraph.children = paragraph.children.flatMap((child): Element["children"] => {
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      if (start === undefined || end === undefined) return [child];
      const from = start + bom;
      const to = end + bom;
      const insertions = inParagraph.filter(
        (ref) => !placed.has(ref.key) && ref.end > from && ref.end <= to,
      );
      if (insertions.length === 0) return [child];

      const slot = (ref: MarkdownInlineReference): Element => {
        placed.add(ref.key);
        return {
          type: "element",
          tagName: "weave-inline-reference",
          properties: { dataReferenceKey: ref.key },
          children: [],
        };
      };

      if (child.type !== "text" || child.value !== text.slice(from, to)) {
        // A transformed span has no reliable internal offsets, but its end is still exact.
        const atEnd = insertions.find((ref) => ref.end === to);
        return atEnd ? [child, slot(atEnd)] : [child];
      }

      const children: Element["children"] = [];
      let previous = from;
      for (const ref of insertions) {
        children.push({ type: "text", value: text.slice(previous, ref.end) }, slot(ref));
        previous = ref.end;
      }
      if (previous < to) children.push({ type: "text", value: text.slice(previous, to) });
      return children;
    });
  }
  return placed;
}
