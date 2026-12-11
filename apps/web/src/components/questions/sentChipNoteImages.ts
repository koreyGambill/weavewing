import {
  isThreadQuestionRecord,
  threadQuestionImageMarkerNumbers,
  threadQuestionImageNumber,
} from "@weave/client-runtime/state/thread-questions";
import type { ArtifactAnswerContextRecord } from "@weave/contracts";

/**
 * The images a sent question chip's note marks, out of the message's images: those named for the
 * question with a number its note still mentions, such as `Q1-image-1.png` for `[Q1 image 1]`.
 */
export function sentChipNoteImages<Image extends { readonly name: string }>(
  record: ArtifactAnswerContextRecord,
  images: ReadonlyArray<Image>,
): Image[] {
  if (!isThreadQuestionRecord(record)) return [];
  const marked = threadQuestionImageMarkerNumbers(record.questionId, record.note);
  if (marked.size === 0) return [];
  return images.filter((image) => {
    const number = threadQuestionImageNumber(record.questionId, image.name);
    return number !== null && marked.has(number);
  });
}
