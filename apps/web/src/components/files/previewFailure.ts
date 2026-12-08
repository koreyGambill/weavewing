import * as Schema from "effect/Schema";

const messages = {
  "notebook-cell-too-large": "A notebook cell is too large to preview.",
  "notebook-too-many-outputs": "A notebook cell has too many outputs to preview.",
  "notebook-unsupported": "Preview supports version 4 notebooks with up to 500 cells.",
  "odf-no-content": "This OpenDocument file has no readable content.",
  "odf-page-count": "This document has no pages or too many pages to preview.",
  "ods-cell-too-large": "A spreadsheet cell is too large to preview.",
  "ods-sheet-count": "This workbook has no sheets or too many sheets to preview.",
  "ods-too-much-text": "This spreadsheet has too much text to preview.",
  "office-invalid": "This file is damaged or is not a valid Office document.",
  "office-not-open-xml": "This is not a valid Office Open XML file.",
  "office-too-large-expanded": "The expanded document is too large to preview safely.",
  "office-too-many-entries": "This file contains too many archive entries to preview.",
  "office-xml-declarations": "This document contains unsupported XML declarations.",
  "rendered-too-large": "The rendered document is too large to preview.",
  "repeated-content-invalid": "This document contains invalid repeated content.",
  "rtf-binary-data": "Invalid rich text binary data.",
  "rtf-byte-escape": "Invalid rich text byte escape.",
  "rtf-code-page": "This rich text code page is not supported.",
  "rtf-damaged": "This rich text document is damaged.",
  "rtf-invalid": "This is not a valid rich text document.",
  "rtf-too-deep": "This rich text document is nested too deeply.",
  "rtf-too-many-pages": "Rich text preview limited to 500 pages.",
  "rtf-too-much-content": "This rich text document has too much content to preview.",
  "word-limited-aliased-part": "Preview limited: this Word document has an aliased document part.",
  "word-limited-archive-paths":
    "Preview limited: this Word document has unsupported archive paths.",
  "word-limited-auxiliary-markup":
    "Preview limited: this Word document has too much auxiliary markup.",
  "word-limited-expanded-markup":
    "Preview limited: this Word document has too much expanded markup.",
  "word-limited-relationship":
    "Preview limited: this Word document has an unsupported document relationship.",
  "word-limited-section-markup": "Preview limited: this Word document has too much section markup.",
  "word-limited-xml-nesting": "Preview limited: this Word document has excessive XML nesting.",
  "word-no-body": "This Word document has no readable body.",
  "word-section-markup": "This Word document has too much section markup.",
  "word-xml-nesting": "This Word document has excessive XML nesting.",
  "workbook-cell-coordinates": "This workbook contains invalid cell coordinates.",
  "workbook-cell-metadata": "This workbook contains invalid cell metadata.",
  "workbook-dimensions": "This workbook contains invalid worksheet dimensions.",
  "workbook-duplicate-styles": "This workbook contains duplicate stylesheet blocks.",
  "workbook-inconsistent-rows": "This workbook contains inconsistent cell rows.",
  "workbook-missing-sheet": "This workbook has a missing worksheet.",
  "workbook-no-data": "This workbook has no worksheet data.",
  "workbook-row-coordinates": "This workbook contains invalid row coordinates.",
  "workbook-sheet-count": "This workbook has invalid or too many sheets.",
  "workbook-structure": "This workbook contains invalid worksheet structure.",
  "workbook-too-many-cells":
    "This workbook exceeds the preview limit: 2 million cells or 8 million grid positions.",
  "workbook-too-many-rows": "This workbook exceeds the preview limit: 250,000 rows.",
  "workbook-xml-nesting": "This workbook contains excessive XML nesting.",
  "xml-invalid": "This document contains invalid or unsupported XML.",
  "xml-too-deep": "This document is nested too deeply to preview.",
  "xml-too-much-content": "This document has too much content to preview.",
} as const;

export class PreviewError extends Schema.TaggedError<PreviewError>()("PreviewError", {
  code: Schema.Literals(Object.keys(messages) as (keyof typeof messages)[]),
}) {
  override get message() {
    return messages[this.code];
  }
}

export const isPreviewError = Schema.is(PreviewError);
