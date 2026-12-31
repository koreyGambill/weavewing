import { designOptions, type DesignOptionView } from "@weave/client-runtime/design-groups";
import { gridDrawingBackground, gridDrawingSvg } from "@weave/client-runtime/visual-grid";
import type { EnvironmentId, ThreadQuestion } from "@weave/contracts";
import { useMemo, useState, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { parse, SvgAst } from "react-native-svg";
import { inlineStyles } from "react-native-svg/css";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { Notice } from "../../../components/ui/Notice";
import { SheetHeader } from "../../../components/ui/SheetHeader";
import { cn } from "../../../lib/cn";
import { useHtmlRenderPage, useHtmlRenderTheme } from "../HtmlRenderWebView";
import {
  gridPage,
  gridPickedSummary,
  tileMockLayout,
  withDrawingViewBox,
  withoutLoadingElements,
  type MockSize,
} from "./visualOptions.logic";

/** What a question card hands the options it shows in place of its option rows. */
export interface VisualOptionsProps {
  readonly environmentId: EnvironmentId;
  readonly question: ThreadQuestion;
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly disabled: boolean;
  /** Picks the option, or unpicks it when it was picked. */
  readonly onToggle: (optionId: string) => void;
  /** Why the last pick or note did not save, repeated over the card when a mock is open large. */
  readonly error?: string | null;
  readonly onDismissError?: () => void;
}

/** Everything an option's tile shows, read as one control. */
const optionAccessibilityLabel = (option: DesignOptionView, picture?: string | null) =>
  [
    option.title,
    option.recommended ? "recommended" : null,
    ...option.marks,
    option.what || null,
    option.cost ? `Cost: ${option.cost}` : null,
    option.why ? `Why: ${option.why}` : null,
    picture ?? null,
  ]
    .filter(Boolean)
    .join(", ");

function OptionLabels({ option }: { readonly option: DesignOptionView }) {
  return (
    <>
      {option.recommended ? (
        <View className="rounded-full bg-adaptive-sky-500-a12-a16 px-2 py-0.5">
          <Text className="font-weave-bold text-2xs text-adaptive-sky-700-300">Recommended</Text>
        </View>
      ) : null}
      {option.marks.map((mark) => (
        <View key={mark} className="rounded-full bg-subtle px-2 py-0.5">
          <Text className="font-weave-bold text-2xs text-foreground-secondary">{mark}</Text>
        </View>
      ))}
    </>
  );
}

function OptionReasons({ option }: { readonly option: DesignOptionView }) {
  return (
    <>
      {option.cost ? (
        <Text className="font-sans text-sm leading-5 text-foreground-secondary">
          <Text className="font-weave-medium text-foreground-muted">Cost: </Text>
          {option.cost}
        </Text>
      ) : null}
      {option.why ? (
        <Text className="font-sans text-sm leading-5 text-foreground-secondary">
          <Text className="font-weave-medium text-foreground-muted">Why: </Text>
          {option.why}
        </Text>
      ) : null}
    </>
  );
}

function PickIndicator(props: { readonly picked: boolean; readonly multiSelect: boolean }) {
  return (
    <View
      className={cn(
        "h-5 w-5 items-center justify-center border",
        props.multiSelect ? "rounded-md" : "rounded-full",
        props.picked ? "border-primary bg-primary" : "border-border",
      )}
    >
      {props.picked ? (
        <SymbolView name="checkmark" size={12} tintColorClassName="accent-primary-foreground" />
      ) : null}
    </View>
  );
}

function DraftError(props: { readonly error?: string | null; readonly onDismiss?: () => void }) {
  if (props.error == null) return null;
  return (
    <Notice
      tone="danger"
      message={props.error}
      dismissLabel="Dismiss error"
      onDismiss={() => props.onDismiss?.()}
    />
  );
}

/**
 * A visual question's options as picture tiles, one to a row at full width: each option's mock,
 * then its title, what it is, and its cost and reasoning. A tap on the picture opens the mocks
 * large, one at a time; a tap on the text picks the option. The mock is the thread's sandboxed HTML
 * render page, which takes no touches here so its picture stays one control.
 */
export function VisualQuestionOptions(props: VisualOptionsProps) {
  const { question } = props;
  const options = designOptions(question);
  const [expanded, setExpanded] = useState<number | null>(null);
  return (
    <View
      accessibilityRole={question.multiSelect ? undefined : "radiogroup"}
      accessibilityLabel={question.prompt}
      className="gap-3"
    >
      {question.multiSelect ? (
        <Text className="font-sans text-xs text-foreground-muted">Choose any that apply</Text>
      ) : null}
      {options.map((option, index) => {
        const tile = {
          option,
          multiSelect: question.multiSelect,
          picked: props.chosenOptionIds.includes(option.id),
          disabled: props.disabled,
          onPick: () => props.onToggle(option.id),
        };
        return option.mockAttachmentId === null ? (
          <OptionTile key={option.id} {...tile} />
        ) : (
          <PicturedOptionTile
            // A new mock is a new page, with its own URL and size.
            key={`${option.id}:${option.mockAttachmentId}`}
            {...tile}
            environmentId={props.environmentId}
            attachmentId={option.mockAttachmentId}
            onExpand={() => setExpanded(index)}
          />
        );
      })}
      {expanded === null ? null : (
        <VisualOptionViewer
          {...props}
          options={options}
          index={expanded}
          onIndex={setExpanded}
          onClose={() => setExpanded(null)}
        />
      )}
    </View>
  );
}

interface TileProps {
  readonly option: DesignOptionView;
  readonly multiSelect: boolean;
  readonly picked: boolean;
  readonly disabled: boolean;
  readonly onPick: () => void;
}

/** A tile's frame: its picture, the pick control holding its text, and its own actions below. */
function OptionTile(
  props: TileProps & {
    readonly picture?: ReactNode;
    readonly pictureState?: string | null;
    readonly actions?: ReactNode;
  },
) {
  const { option } = props;
  return (
    <View
      className={cn(
        "w-full overflow-hidden rounded-2xl border-2",
        props.picked ? "border-primary" : "border-border",
      )}
    >
      {props.picture}
      <Pressable
        accessibilityRole={props.multiSelect ? "checkbox" : "radio"}
        accessibilityLabel={optionAccessibilityLabel(option, props.pictureState)}
        accessibilityState={{ checked: props.picked, disabled: props.disabled }}
        disabled={props.disabled}
        onPress={props.onPick}
        className="active:opacity-80"
      >
        <View
          className={cn("flex-row items-start gap-3 px-3.5 py-3", props.picked && "bg-primary/10")}
        >
          <View className="mt-0.5">
            <PickIndicator picked={props.picked} multiSelect={props.multiSelect} />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
              <Text
                className={cn(
                  "font-weave-bold text-sm",
                  props.picked ? "text-foreground" : "text-foreground-secondary",
                )}
              >
                {option.title}
              </Text>
              <OptionLabels option={option} />
            </View>
            {option.what ? (
              <Text className="font-sans text-sm leading-5 text-foreground-muted">
                {option.what}
              </Text>
            ) : null}
            <OptionReasons option={option} />
          </View>
        </View>
      </Pressable>
      {props.actions}
    </View>
  );
}

function PicturedOptionTile(
  props: TileProps & {
    readonly environmentId: EnvironmentId;
    readonly attachmentId: string;
    readonly onExpand: () => void;
  },
) {
  const { option } = props;
  const page = useHtmlRenderPage(props.environmentId, props.attachmentId, `Mock: ${option.title}`);
  const [size, setSize] = useState<MockSize>();
  const [width, setWidth] = useState(0);
  const layout = tileMockLayout(size, width);
  const note = page.status === "failed" ? "Preview unavailable" : layout.note;
  return (
    <OptionTile
      {...props}
      pictureState={
        page.status === "failed"
          ? "preview unavailable"
          : layout.note === null
            ? null
            : `preview ${layout.note.toLowerCase()}`
      }
      picture={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Expand ${option.title}`}
          accessibilityHint="Opens the mocks large, one at a time"
          onPress={props.onExpand}
          onLayout={(event) => {
            const next = event.nativeEvent.layout.width;
            if (next === width) return;
            setWidth(next);
            if (width > 0) setSize(undefined);
          }}
          style={{ height: layout.frameHeight }}
          className="overflow-hidden border-b border-border bg-subtle active:opacity-80"
        >
          <View
            style={{
              width: layout.layoutWidth || "100%",
              height: layout.layoutHeight,
              transform: [{ scale: layout.scale }],
              transformOrigin: "top left",
            }}
          >
            {page.render({ nested: true, pageTouches: false, onContentSize: setSize })}
          </View>
          <View
            pointerEvents="none"
            className="absolute right-2 top-2 h-8 w-8 items-center justify-center rounded-full border border-border bg-card"
          >
            <SymbolView
              name="arrow.up.left.and.arrow.down.right"
              size={16}
              tintColorClassName="accent-foreground"
            />
          </View>
        </Pressable>
      }
      actions={
        note === null ? null : (
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-3.5 py-2">
            <Text className="min-w-0 flex-1 font-sans text-xs text-foreground-muted">{note}</Text>
            {page.status === "failed" ? (
              <Button
                label="Reload"
                size="compact"
                accessibilityLabel={`Reload the preview of ${option.title}`}
                onPress={page.reload}
              />
            ) : null}
          </View>
        )
      }
    />
  );
}

function ExpandedMock(props: {
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
  readonly title: string;
}) {
  const page = useHtmlRenderPage(props.environmentId, props.attachmentId, `Mock: ${props.title}`);
  return <View className="flex-1">{page.render({ nested: false })}</View>;
}

// The mock keeps at least this much of a short screen; text above and below it scrolls instead.
const VIEWER_DETAILS_MAX_SHARE = 0.3;

/** One option's mock on its own screen, stepping through the question's options. */
function VisualOptionViewer(
  props: VisualOptionsProps & {
    readonly options: ReadonlyArray<DesignOptionView>;
    readonly index: number;
    readonly onIndex: (index: number) => void;
    readonly onClose: () => void;
  },
) {
  const { height } = useWindowDimensions();
  const current = Math.min(Math.max(0, props.index), props.options.length - 1);
  const option = props.options[current];
  if (option === undefined) return null;
  const previous = current > 0 ? current - 1 : null;
  const next = current < props.options.length - 1 ? current + 1 : null;
  const picked = props.chosenOptionIds.includes(option.id);
  const hasDetails =
    option.recommended ||
    option.marks.length > 0 ||
    option.what !== "" ||
    option.cost !== null ||
    option.why !== null;
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={props.onClose}
    >
      {/* A Modal is its own native hierarchy, so it measures its own safe area. */}
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView style={{ flex: 1 }}>
            <SheetHeader
              presentation="inline"
              title={option.title}
              subtitle={`${props.question.id} · Option ${current + 1} of ${props.options.length}`}
              accessibilityLabel="Close mock"
              onClose={props.onClose}
            />
            {hasDetails ? (
              <ScrollView
                style={{ flexGrow: 0, maxHeight: height * VIEWER_DETAILS_MAX_SHARE }}
                contentContainerClassName="gap-1 px-4 pb-2"
              >
                <View className="flex-row flex-wrap items-center gap-1">
                  <OptionLabels option={option} />
                </View>
                {option.what ? (
                  <Text className="font-sans text-sm leading-5 text-foreground-muted">
                    {option.what}
                  </Text>
                ) : null}
                <OptionReasons option={option} />
              </ScrollView>
            ) : null}
            {option.mockAttachmentId === null ? (
              <View className="flex-1 items-center justify-center">
                <Text className="font-sans text-sm text-foreground-muted">No picture</Text>
              </View>
            ) : (
              <ExpandedMock
                key={`${option.id}:${option.mockAttachmentId}`}
                environmentId={props.environmentId}
                attachmentId={option.mockAttachmentId}
                title={option.title}
              />
            )}
            <View className="gap-2 px-4 pt-2 pb-3">
              <DraftError error={props.error} onDismiss={props.onDismissError} />
              <View className="flex-row items-center gap-2">
                <Button
                  label="Previous"
                  size="compact"
                  accessibilityLabel="Previous option"
                  disabled={previous === null}
                  onPress={() => previous !== null && props.onIndex(previous)}
                />
                <View className="flex-1" />
                <Button
                  label="Next"
                  size="compact"
                  accessibilityLabel="Next option"
                  disabled={next === null}
                  onPress={() => next !== null && props.onIndex(next)}
                />
              </View>
              <Button
                label={picked ? "Selected" : "Select this"}
                accessibilityLabel={picked ? `Unselect ${option.title}` : `Select ${option.title}`}
                tone={picked ? "secondary" : "primary"}
                fullWidth
                disabled={props.disabled}
                onPress={() => props.onToggle(option.id)}
              />
            </View>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}

// Inline the drawing's own <style> rules, as an image would apply them, after dropping anything
// that loads, then give a pixel-sized drawing a viewBox so it scales into its tile.
const drawingMiddleware = (node: Parameters<typeof withoutLoadingElements>[0]) =>
  withDrawingViewBox(inlineStyles(withoutLoadingElements(node)));

/** A grid option's SVG drawing, themed, or a blank square when it is not one. */
function GridDrawing(props: {
  readonly svg: string | null;
  readonly ink: string | undefined;
  readonly backgroundColor: string | undefined;
  readonly large?: boolean;
}) {
  const size = props.large ? "aspect-square w-full max-w-[480px]" : "h-10 w-10";
  const ast = useMemo(() => {
    if (props.svg === null) return null;
    try {
      return parse(props.svg, drawingMiddleware);
    } catch {
      return null;
    }
  }, [props.svg]);
  if (ast === null) return <View className={cn(size, "rounded-md bg-subtle")} />;
  return (
    <View className={size} style={{ backgroundColor: props.backgroundColor }}>
      <SvgAst
        ast={ast}
        override={{ width: "100%", height: "100%", color: props.ink, accessible: false }}
      />
    </View>
  );
}

/**
 * A grid question's options as small picture tiles, three rows to a page. Picks stay across
 * pages, and the line under the grid names every pick, so a title cut short on its tile still reads
 * in full.
 */
export function VisualGridOptions(props: VisualOptionsProps) {
  const { question } = props;
  const options = designOptions(question);
  const { appearance, variables } = useHtmlRenderTheme();
  const [width, setWidth] = useState(0);
  const [anchor, setAnchor] = useState(() =>
    Math.max(
      0,
      options.findIndex((option) => props.chosenOptionIds.includes(option.id)),
    ),
  );
  const page = gridPage({ optionCount: options.length, width, anchor });
  const picked = options.filter((option) => props.chosenOptionIds.includes(option.id));
  const recommended = options.filter((option) => option.recommended);
  const template = question.visual?.template;
  const [enlarged, setEnlarged] = useState<DesignOptionView | null>(null);
  const drawingOf = ({ drawing }: DesignOptionView) => ({
    svg: drawing === null ? null : gridDrawingSvg(template, drawing, variables),
    ink: variables["--foreground"],
    backgroundColor:
      drawing === null ? undefined : gridDrawingBackground(template, drawing, appearance),
  });
  return (
    <View className="gap-2">
      {question.multiSelect ? (
        <Text className="font-sans text-xs text-foreground-muted">Choose any that apply</Text>
      ) : null}
      <View
        accessibilityRole={question.multiSelect ? undefined : "radiogroup"}
        accessibilityLabel={question.prompt}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        className="gap-2"
      >
        {page.rows.map((row) => (
          <View key={row.slot} className="min-h-[88px] flex-row gap-2">
            {row.cells.map(({ slot, index }) => {
              const option = index === null ? undefined : options[index];
              if (index === null || option === undefined)
                return <View key={slot} className="flex-1" />;
              const chosen = props.chosenOptionIds.includes(option.id);
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                  accessibilityLabel={optionAccessibilityLabel(option)}
                  accessibilityState={{ checked: chosen, disabled: props.disabled }}
                  disabled={props.disabled}
                  onPress={() => {
                    setAnchor(index);
                    props.onToggle(option.id);
                  }}
                  onLongPress={() => setEnlarged(option)}
                  accessibilityActions={[{ name: "enlarge", label: "Enlarge the drawing" }]}
                  onAccessibilityAction={() => setEnlarged(option)}
                  className={cn(
                    "min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl px-1.5 py-2 active:opacity-70",
                    chosen
                      ? "border-2 border-primary bg-primary/10"
                      : "border border-border bg-input",
                  )}
                >
                  <GridDrawing {...drawingOf(option)} />
                  <Text
                    numberOfLines={2}
                    className={cn(
                      "text-center text-xs",
                      chosen
                        ? "font-weave-bold text-foreground"
                        : "font-sans text-foreground-secondary",
                    )}
                  >
                    {option.title}
                  </Text>
                  {option.recommended ? (
                    <View className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-adaptive-sky-600-400" />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
      {page.paged ? (
        <View className="flex-row items-center gap-2">
          <Button
            label="Previous"
            size="compact"
            accessibilityLabel="Previous page"
            disabled={page.previous === null}
            onPress={() => page.previous !== null && setAnchor(page.previous)}
          />
          <Text
            accessibilityLiveRegion="polite"
            className="flex-1 text-center font-sans text-sm tabular-nums text-foreground-muted"
          >
            Page {page.label}
          </Text>
          <Button
            label="Next"
            size="compact"
            accessibilityLabel="Next page"
            disabled={page.next === null}
            onPress={() => page.next !== null && setAnchor(page.next)}
          />
        </View>
      ) : null}
      <Text accessibilityLiveRegion="polite" className="font-sans text-xs text-foreground-muted">
        {gridPickedSummary(picked.map((option) => option.title))}
        {recommended.length > 0
          ? ` · Recommended: ${recommended.map((option) => option.title).join(", ")}`
          : ""}
      </Text>
      <Text className="font-sans text-xs text-foreground-muted">
        Touch and hold a drawing to enlarge it.
      </Text>
      {enlarged === null ? null : (
        <Modal
          visible
          animationType="slide"
          presentationStyle="fullScreen"
          onRequestClose={() => setEnlarged(null)}
        >
          {/* A Modal is its own native hierarchy, so it measures its own safe area. */}
          <SafeAreaProvider style={{ flex: 1 }}>
            <View className="flex-1 bg-screen">
              <SafeAreaView style={{ flex: 1 }}>
                <SheetHeader
                  presentation="inline"
                  title={enlarged.title}
                  accessibilityLabel="Close drawing"
                  onClose={() => setEnlarged(null)}
                />
                <View className="flex-1 items-center justify-center p-6">
                  <GridDrawing {...drawingOf(enlarged)} large />
                </View>
              </SafeAreaView>
            </View>
          </SafeAreaProvider>
        </Modal>
      )}
    </View>
  );
}
