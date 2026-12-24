import { useAtomValue } from "@effect/atom-react";
import {
  MAX_GOAL_REVIEW_PINS,
  type EnvironmentId,
  type GoalReview,
  type GoalReviewAnswer,
  type GoalReviewPin,
  type GroupId,
} from "@weave/contracts";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleIcon,
  ImageOffIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useAssetUrlState } from "../../assets/assetUrls";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { cn, randomUUID } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { GoalAge } from "./GoalAnswers";
import { ContributorLink, PhaseDocument } from "./GoalPhaseList";
import { isPicture, type PhaseFile } from "./goalPhases.logic";
import { pictureResource, PictureViewer } from "./GoalPictureGallery";
import {
  answerLabel,
  EMPTY_DRAFT,
  goalReviewsQuery,
  reviewFacts,
  reviewFiles,
  useGoalReviewStore,
  type QueuedReview,
  type ReviewDraft,
} from "./goalReviews";
import { openInitiative } from "./openInitiative";
import { ReviewEye } from "./ReviewMark";
import { useGoalMutation } from "./state";

interface ReviewPicture {
  readonly file: PhaseFile;
  /** Its place among all the review's files, which is what a pin names. */
  readonly index: number;
}

const PIN_STEP = 0.01;
const within = (share: number) => Math.min(1, Math.max(0, share));

function Pin({
  number,
  pin,
  onMove,
  onRemove,
}: {
  number: number;
  pin: GoalReviewPin;
  onMove?: ((pin: GoalReviewPin) => void) | undefined;
  onRemove?: (() => void) | undefined;
}) {
  const look =
    "absolute grid size-6 -translate-1/2 place-items-center rounded-full border-2 border-background bg-review text-xs font-semibold text-background";
  const place = { left: `${pin.x * 100}%`, top: `${pin.y * 100}%` };
  if (!onMove)
    return (
      <span aria-hidden className={cn(look, "pointer-events-none")} style={place}>
        {number}
      </span>
    );
  function onKeyDown(event: KeyboardEvent) {
    const by = {
      ArrowLeft: [-PIN_STEP, 0],
      ArrowRight: [PIN_STEP, 0],
      ArrowUp: [0, -PIN_STEP],
      ArrowDown: [0, PIN_STEP],
    }[event.key];
    if (event.key === "Delete" || event.key === "Backspace") onRemove?.();
    else if (by) onMove?.({ ...pin, x: within(pin.x + by[0]!), y: within(pin.y + by[1]!) });
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return (
    <button
      type="button"
      aria-label={`Pin ${number}. Arrow keys move it, Delete removes it.`}
      className={cn(
        look,
        "cursor-move outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
      )}
      style={place}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {number}
    </button>
  );
}

/** One picture at a time. While the user marks it, a press sets a numbered pin. */
function Stage({
  picture,
  environmentId,
  pins,
  marking,
  onLook,
  onPin,
  onMove,
  onRemove,
}: {
  picture: ReviewPicture;
  environmentId: EnvironmentId;
  pins: ReviewDraft["pins"];
  marking: boolean;
  onLook: () => void;
  onPin: (x: number, y: number) => void;
  onMove: (at: number, pin: ReviewDraft["pins"][number]) => void;
  onRemove: (at: number) => void;
}) {
  const { file, index } = picture;
  const resource = pictureResource(file);
  const url = useAssetUrlState(environmentId, resource);
  const [broken, setBroken] = useState(false);
  function onPointerDown(event: PointerEvent<HTMLSpanElement>) {
    if (event.button !== 0) return;
    if (!marking) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    onPin(
      within((event.clientX - box.left) / box.width),
      within((event.clientY - box.top) / box.height),
    );
  }
  return (
    <div
      className={cn(
        "grid min-h-40 place-items-center overflow-hidden rounded-lg border bg-muted/40",
        marking ? "border-review" : "border-border",
      )}
    >
      {broken || url._tag === "Failure" ? (
        <span className="flex flex-col items-center gap-1 p-6 text-center text-xs text-muted-foreground">
          <ImageOffIcon aria-hidden className="size-5" />
          {file.name} is no longer available
        </span>
      ) : (
        url._tag === "Success" && (
          <span
            className={cn("relative block w-fit", marking && "cursor-crosshair")}
            onPointerDown={onPointerDown}
          >
            <img
              src={url.url}
              alt={file.name}
              draggable={false}
              className="block max-h-[34dvh] sm:max-h-[min(26rem,46dvh)] max-w-full select-none"
              onError={() => setBroken(true)}
            />
            {!marking && (
              <button
                type="button"
                aria-label={`Look at ${file.name} closely`}
                className="absolute inset-0 cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={onLook}
              />
            )}
            {pins.map(
              (pin, at) =>
                pin.file === index && (
                  <Pin
                    key={pin.id}
                    number={at + 1}
                    pin={pin}
                    onMove={marking ? (moved) => onMove(at, { ...pin, ...moved }) : undefined}
                    onRemove={() => onRemove(at)}
                  />
                ),
            )}
          </span>
        )
      )}
    </div>
  );
}

function Thumbnail({
  picture: { file },
  environmentId,
  pressed,
  onPress,
}: {
  picture: ReviewPicture;
  environmentId: EnvironmentId;
  pressed: boolean;
  onPress: () => void;
}) {
  const url = useAssetUrlState(environmentId, pictureResource(file));
  return (
    <button
      type="button"
      aria-label={file.name}
      aria-pressed={pressed}
      className={cn(
        "h-11.5 w-18 shrink-0 cursor-pointer overflow-hidden rounded-md border bg-muted/40 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        pressed ? "border-review ring-1 ring-review" : "border-border",
      )}
      onClick={onPress}
    >
      {url._tag === "Success" && (
        <img src={url.url} alt="" className="size-full object-cover object-left-top" />
      )}
    </button>
  );
}

function Notes({
  draft,
  pictures,
  onDraft,
  onPicture,
  onAdd,
}: {
  draft: ReviewDraft;
  pictures: readonly ReviewPicture[];
  onDraft: (draft: ReviewDraft) => void;
  onPicture: (index: number) => void;
  /** Sets a pin without a pointer. */
  onAdd: (() => void) | undefined;
}) {
  const { pins, note } = draft;
  return (
    <div className="space-y-2 rounded-lg border border-border bg-accent/40 p-3">
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <p>
          {pictures.length > 0
            ? "Press the picture to point at something, or just write."
            : "Say what is off."}
        </p>
        {onAdd && (
          <Button size="xs" variant="ghost-muted" onClick={onAdd}>
            Add a pin
          </Button>
        )}
      </div>
      {pins.map((pin, at) => (
        <div key={pin.id} className="flex items-start gap-2">
          <span
            aria-hidden
            className="mt-1.5 grid size-5.5 shrink-0 place-items-center rounded-full bg-review text-xs font-semibold text-background"
          >
            {at + 1}
          </span>
          <Textarea
            data-pin={at}
            rows={1}
            maxLength={1_000}
            aria-label={`Note ${at + 1}`}
            placeholder="What is off here?"
            value={pin.note}
            onFocus={() => onPicture(pin.file)}
            onChange={(event) =>
              onDraft({ ...draft, pins: pins.with(at, { ...pin, note: event.target.value }) })
            }
          />
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`Remove pin ${at + 1}`}
            onClick={() => onDraft({ ...draft, pins: pins.toSpliced(at, 1) })}
          >
            <XIcon />
          </Button>
        </div>
      ))}
      <Textarea
        rows={2}
        maxLength={4_000}
        aria-label="General note"
        placeholder={pins.length > 0 ? "Anything else" : "What is off?"}
        value={note}
        onChange={(event) => onDraft({ ...draft, note: event.target.value })}
      />
    </div>
  );
}

/** The notes as text, to paste into a message once the review itself takes no more. */
const draftText = ({ pins, note }: ReviewDraft, files: readonly PhaseFile[]) =>
  [
    ...pins.flatMap((pin) =>
      pin.note.trim() === "" ? [] : [`${files[pin.file]?.name ?? "Picture"}: ${pin.note.trim()}`],
    ),
    note.trim(),
  ]
    .filter((line) => line !== "")
    .join("\n");

/** What the user answered before, for a review opened to read it again. */
function GivenAnswer({ review }: { review: GoalReview }) {
  const { answer, state, closedAt } = review;
  if (state === "withdrawn")
    return (
      <p className="text-muted-foreground">
        Taken back by its agent <GoalAge at={closedAt} />
      </p>
    );
  if (!answer) return null;
  return (
    <div className="space-y-1">
      <p>
        <span className="font-semibold">{answerLabel(answer)}</span> <GoalAge at={closedAt} />
      </p>
      {answer.kind === "off" && (
        <>
          <ol className="space-y-1">
            {answer.pins.map(
              ({ note, file, x, y }, at) =>
                note.trim() !== "" && (
                  <li key={`${file}:${x}:${y}`} className="flex gap-2">
                    <span className="text-muted-foreground">{at + 1}.</span>
                    <span className="whitespace-pre-line wrap-anywhere">{note}</span>
                  </li>
                ),
            )}
          </ol>
          {answer.note.trim() !== "" && (
            <p className="whitespace-pre-line wrap-anywhere">{answer.note}</p>
          )}
        </>
      )}
    </div>
  );
}

function ReviewBody({
  item,
  review,
  over,
  onSending,
  onAnswered,
}: {
  item: QueuedReview;
  review: GoalReview;
  /** How it ended elsewhere while it was open here. */
  over: "answered" | "withdrawn" | null;
  onSending: (sending: boolean) => void;
  /** Null when it was over before the user answered here. */
  onAnswered: (answer: GoalReviewAnswer | null) => void;
}) {
  const { environmentId } = item;
  const { offer, offeredBy, offeredAt } = review;
  const mutation = useGoalMutation(environmentId);
  const saved = useGoalReviewStore(({ drafts }) => drafts.get(review.id)) ?? EMPTY_DRAFT;
  const setDraft = useGoalReviewStore(({ draft }) => draft);
  const close = useGoalReviewStore((store) => store.close);
  const form = useRef<HTMLDivElement>(null);
  const files = reviewFiles(review);
  const pictures = files.flatMap((file, index) => (isPicture(file) ? [{ file, index }] : []));
  const documents = files.filter((file) => !isPicture(file));
  const [shown, setShown] = useState(pictures[0]?.index);
  const [large, setLarge] = useState(false);
  const picture = pictures.find(({ index }) => index === shown);
  const facts = reviewFacts(offer);
  const isOpen = review.state === "open";
  const draft = isOpen ? saved : EMPTY_DRAFT;
  const change = (next: ReviewDraft) => setDraft(review.id, next);
  const pins = isOpen
    ? draft.pins
    : review.answer?.kind === "off"
      ? review.answer.pins.map((pin) => ({ ...pin, id: `${pin.file}:${pin.x}:${pin.y}` }))
      : [];
  const wrote = draft.note.trim() !== "" || draft.pins.some(({ note }) => note.trim() !== "");
  const copy = useCopyToClipboard<null>();
  async function answer(given: GoalReviewAnswer) {
    onSending(true);
    const sent = await mutation.change({
      type: "group.answer-review",
      groupId: item.goalId,
      reviewId: review.id,
      answer: given,
    });
    if (!sent) return onSending(false);
    change(EMPTY_DRAFT);
    onAnswered(given);
  }
  function addPin(x: number, y: number) {
    if (picture === undefined || pins.length >= MAX_GOAL_REVIEW_PINS) return;
    flushSync(() =>
      change({
        ...draft,
        pins: [...pins, { id: randomUUID(), file: picture.index, x, y, note: "" }],
      }),
    );
    form.current
      ?.querySelector<HTMLElement>(
        `[data-pin="${pins.length}"] textarea, textarea[data-pin="${pins.length}"]`,
      )
      ?.focus();
  }
  return (
    <>
      <div ref={form} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-4">
        <div>
          <h2 className="text-xl leading-snug font-semibold wrap-anywhere">{offer.question}</h2>
          {offer.why && <p className="mt-1 text-muted-foreground wrap-anywhere">{offer.why}</p>}
        </div>
        {picture && (
          <div className="space-y-2">
            <Stage
              key={picture.index}
              {...{ picture, environmentId, pins }}
              marking={isOpen && draft.marking}
              onLook={() => setLarge(true)}
              onPin={addPin}
              onMove={(at, pin) => change({ ...draft, pins: draft.pins.with(at, pin) })}
              onRemove={(at) => change({ ...draft, pins: draft.pins.toSpliced(at, 1) })}
            />
            <div className="flex flex-wrap items-center gap-2">
              {pictures.length > 1 &&
                pictures.map((candidate) => (
                  <Thumbnail
                    key={candidate.index}
                    picture={candidate}
                    environmentId={environmentId}
                    pressed={candidate.index === shown}
                    onPress={() => setShown(candidate.index)}
                  />
                ))}
              <span className="min-w-0 text-xs text-muted-foreground wrap-anywhere">
                {picture.file.name}
              </span>
            </div>
          </div>
        )}
        {large && (
          <PictureViewer
            files={pictures.map(({ file }) => file)}
            index={Math.max(
              0,
              pictures.findIndex(({ index }) => index === shown),
            )}
            environmentId={environmentId}
            onClose={() => setLarge(false)}
          />
        )}
        {documents.length > 0 && (
          <ul aria-label="Documents" className="flex flex-wrap gap-x-4 gap-y-1">
            {documents.map((file) => (
              <li key={`${file.thread.threadId}:${file.path ?? file.artifactId ?? file.name}`}>
                <PhaseDocument file={file} />
              </li>
            ))}
          </ul>
        )}
        {facts.length > 0 && (
          <ul aria-label="What is proven" className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
            {facts.map(({ text, proven }) => (
              <li
                key={text}
                className={cn("flex items-start gap-1.5", !proven && "text-muted-foreground")}
              >
                <span className="flex h-4 items-center">
                  {proven ? (
                    <CheckIcon role="img" aria-label="Proven" className="size-3 text-success" />
                  ) : (
                    <CircleIcon role="img" aria-label="Not proven" className="size-2.5" />
                  )}
                </span>
                <span className="wrap-anywhere">{text}</span>
              </li>
            ))}
          </ul>
        )}
        {!isOpen && <GivenAnswer review={review} />}
        {isOpen && draft.marking && (
          <Notes
            {...{ draft, pictures }}
            onDraft={change}
            onPicture={setShown}
            onAdd={picture && (() => addPin(0.5, 0.5))}
          />
        )}
        <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          Offered by
          <span onClickCapture={close}>
            <ContributorLink contributor={offeredBy} quiet />
          </span>
          <GoalAge at={offeredAt} />
          <span className="ms-auto sm:hidden">
            <OpenGoal item={item} />
          </span>
        </div>
        {mutation.error && over === null && <p role="alert">{mutation.error}</p>}
      </div>
      {over && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3">
          <p role="status" className="min-w-0 flex-1 max-sm:basis-full">
            {over === "answered"
              ? "This review was already answered elsewhere."
              : "The agent took this review back."}
            {wrote && " Your notes were not sent."}
          </p>
          {wrote && (
            <Button
              variant="outline"
              onClick={() => copy.copyToClipboard(draftText(draft, files), null)}
            >
              {copy.isCopied ? "Copied" : "Copy my notes"}
            </Button>
          )}
          <Button onClick={() => onAnswered(null)}>Continue</Button>
        </div>
      )}
      {isOpen && !over && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border px-5 py-3 max-sm:gap-1 max-sm:px-2.5">
          {!mutation.allowed ? (
            <p className="text-muted-foreground">You can read this review but not answer it.</p>
          ) : draft.marking ? (
            <>
              <Button
                disabled={!wrote || mutation.pending}
                onClick={() =>
                  void answer({
                    kind: "off",
                    pins: draft.pins.flatMap(({ id: _id, ...pin }) =>
                      pin.note.trim() === "" ? [] : [pin],
                    ),
                    note: draft.note,
                  })
                }
              >
                Send to the agent
              </Button>
              <Button variant="ghost-muted" onClick={() => change({ ...draft, marking: false })}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              <Button disabled={mutation.pending} onClick={() => void answer({ kind: "good" })}>
                Looks good
              </Button>
              <Button
                variant="outline"
                disabled={mutation.pending}
                onClick={() => change({ ...draft, marking: true })}
              >
                Something is off
              </Button>
              <Button
                variant="ghost-muted"
                disabled={mutation.pending}
                onClick={() => void answer({ kind: "no_need" })}
              >
                No need
              </Button>
            </>
          )}
          <span className="ms-auto max-sm:hidden">
            <OpenGoal item={item} />
          </span>
        </div>
      )}
    </>
  );
}

function OpenGoal({ item: { environmentId, goalId, arc } }: { item: QueuedReview }) {
  const close = useGoalReviewStore((store) => store.close);
  if (arc === null) return null;
  return (
    <Button
      variant="ghost-muted"
      size="sm"
      onClick={() => {
        close();
        openInitiative(environmentId, arc.id, { goalId });
      }}
    >
      Open the goal
    </Button>
  );
}

function LoadedReview({
  item,
  onAnswered,
}: {
  item: QueuedReview;
  onAnswered: (answer: GoalReviewAnswer | null) => void;
}) {
  const { environmentId, goalId, id, question } = item;
  const canRead = useAtomValue(goalReviewsQuery.permissionAtom(environmentId));
  const query = useEnvironmentQuery(
    canRead ? goalReviewsQuery({ environmentId, input: { goalId } }) : null,
  );
  // An answer reads the goal's reviews again, and the one on screen stays until the next.
  const [review, setReview] = useState<GoalReview | null>(null);
  const [sending, setSending] = useState(false);
  const found = query.data?.reviews.find((candidate) => candidate.id === id) ?? null;
  if (review === null && found !== null) setReview(found);
  const ended = review?.state === "open" && !sending ? found?.state : undefined;
  const over = ended === undefined || ended === "open" ? null : ended;
  if (review) return <ReviewBody {...{ item, review, over, onAnswered }} onSending={setSending} />;
  return (
    <div className="space-y-2 px-5 pb-5">
      <h2 className="text-xl leading-snug font-semibold wrap-anywhere">{question}</h2>
      <p role="status" className="text-muted-foreground">
        {!canRead
          ? "Reading reviews requires history access."
          : query.error
            ? "Could not load this review."
            : query.data
              ? "This review is gone."
              : "Loading…"}
        {query.error && (
          <Button size="xs" variant="ghost" onClick={query.refresh}>
            Retry
          </Button>
        )}
      </p>
    </div>
  );
}

function Reviews({ queue, onClose }: { queue: readonly QueuedReview[]; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const [given, setGiven] = useState<ReadonlyMap<string, GoalReviewAnswer | null>>(new Map());
  const item = queue[at];
  const left = [...queue.keys()].filter((index) => !given.has(queue[index]!.id));
  const back = left.findLast((index) => index < at);
  const forward = left.find((index) => index > at);
  function next(id: string, answer: GoalReviewAnswer | null) {
    const answers = new Map(given).set(id, answer);
    setGiven(answers);
    const after = [...queue.keys()].filter((index) => !answers.has(queue[index]!.id));
    setAt(after.find((index) => index > at) ?? after[0] ?? queue.length);
  }
  const place = item ? `Review ${at + 1} of ${queue.length}` : "All reviewed";
  return (
    <>
      <div className="flex items-center gap-2 px-5 pt-4 pb-3 pe-12 text-xs">
        <ReviewEye className="size-4.5" />
        <DialogTitle className="min-w-0">
          <span className="line-clamp-1 text-xs font-normal">
            <span className="whitespace-nowrap">{place}</span>
            {item && (
              <span className="text-muted-foreground">
                {item.arc && <span className="max-sm:hidden">{` · ${item.arc.name}`}</span>}
                {` · ${item.goal}`}
              </span>
            )}
          </span>
        </DialogTitle>
        {queue.length > 1 && item && (
          <span className="ms-auto flex shrink-0 gap-1">
            {(
              [
                ["Previous review", back, <ChevronLeftIcon key="back" />],
                ["Next review", forward, <ChevronRightIcon key="forward" />],
              ] as const
            ).map(([label, target, icon]) => (
              <Button
                key={label}
                size="icon-xs"
                variant="ghost-muted"
                aria-label={label}
                disabled={target === undefined}
                onClick={() => target !== undefined && setAt(target)}
              >
                {icon}
              </Button>
            ))}
          </span>
        )}
      </div>
      {item ? (
        <LoadedReview key={item.id} item={item} onAnswered={(answer) => next(item.id, answer)} />
      ) : (
        <div className="space-y-3 px-5 pb-5">
          <h2 className="text-xl font-semibold">That was everything</h2>
          <ul className="space-y-1.5">
            {queue.map(({ id, question }) => (
              <li key={id} className="wrap-anywhere">
                <span className="font-semibold">
                  {given.get(id) ? answerLabel(given.get(id)!) : "Already over"}
                </span>{" "}
                <span className="text-muted-foreground">· {question}</span>
              </li>
            ))}
          </ul>
          <Button onClick={onClose}>Done</Button>
        </div>
      )}
    </>
  );
}

/** Shows the reviews somebody opened, one after another, over whatever they were doing. */
export function GoalReviewDialogHost() {
  const queue = useGoalReviewStore((store) => store.queue);
  const close = useGoalReviewStore((store) => store.close);
  return (
    <Dialog open={queue.length > 0} onOpenChange={(open) => !open && close()}>
      <DialogPopup className="max-w-3xl max-sm:h-full max-sm:max-h-dvh">
        {queue.length > 0 && (
          <div className="flex min-h-0 flex-1 flex-col text-sm">
            <Reviews key={queue[0]!.id} queue={queue} onClose={close} />
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}

/** The goal's reviews that are over, with what the user said, each to be read again. */
export function PastReviews({
  environmentId,
  goalId,
  goal,
  arc,
  heading,
}: {
  environmentId: EnvironmentId;
  goalId: GroupId;
  goal: string;
  arc: QueuedReview["arc"];
  heading: ReactNode;
}) {
  const canRead = useAtomValue(goalReviewsQuery.permissionAtom(environmentId));
  const { data } = useEnvironmentQuery(
    canRead ? goalReviewsQuery({ environmentId, input: { goalId } }) : null,
  );
  const show = useGoalReviewStore((store) => store.show);
  const past = data?.reviews.filter(({ state }) => state !== "open") ?? [];
  if (past.length === 0) return null;
  return (
    <section aria-label="Reviews" className="pb-3">
      {heading}
      <ul>
        {past.map(({ id, offer, answer, closedAt }) => (
          <li key={id} className="flex items-baseline gap-2.5 border-b border-border py-2">
            <ReviewEye className="relative top-0.5" />
            <span className="min-w-0 flex-1 wrap-anywhere">
              {answer ? answerLabel(answer) : "Taken back by its agent"}
              <button
                type="button"
                className="block cursor-pointer text-start text-xs text-muted-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onClick={() =>
                  show([{ environmentId, goalId, goal, arc, id, question: offer.question }])
                }
              >
                {offer.question}
              </button>
            </span>
            <GoalAge at={closedAt} />
          </li>
        ))}
      </ul>
    </section>
  );
}
