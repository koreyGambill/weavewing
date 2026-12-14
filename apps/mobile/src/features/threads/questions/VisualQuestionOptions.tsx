import { designOptions, type DesignOptionView } from "@weave/client-runtime/design-groups";
import { gridDrawingSvg } from "@weave/client-runtime/visual-grid";
import type { EnvironmentId, ThreadQuestion } from "@weave/contracts";
import { useMemo, useState } from "react";
import { Modal, Pressable, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { parse, SvgAst } from "react-native-svg";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { SheetHeader } from "../../../components/ui/SheetHeader";
import { cn } from "../../../lib/cn";
import { useHtmlRenderPage, useHtmlRenderTheme } from "../HtmlRenderWebView";
import {
  gridPage,
  gridPickedSummary,
  tileMockCut,
  tileMockHeight,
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
}

const optionAccessibilityLabel = (option: DesignOptionView) =>
  [option.title, option.recommended ? "recommended" : null, option.what || null]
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

/**
 * A visual question's options as picture tiles, one to a row at full width: each option's mock,
 * then its title and what it is. A tap anywhere on a tile picks it; its corner button opens the
 * mocks large, one at a time. The mock is the thread's sandboxed HTML render page, which takes no
 * touches here so the tile stays one control.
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
      {options.map((option, index) => (
        <VisualOptionTile
          key={option.id}
          environmentId={props.environmentId}
          option={option}
          multiSelect={question.multiSelect}
          picked={props.chosenOptionIds.includes(option.id)}
          disabled={props.disabled}
          onPick={() => props.onToggle(option.id)}
          onExpand={() => setExpanded(index)}
        />
      ))}
      {expanded === null ? null : (
        <VisualOptionViewer
          environmentId={props.environmentId}
          question={question}
          options={options}
          index={expanded}
          onIndex={setExpanded}
          chosenOptionIds={props.chosenOptionIds}
          disabled={props.disabled}
          onPick={props.onToggle}
          onClose={() => setExpanded(null)}
        />
      )}
    </View>
  );
}

function TileMock(props: {
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
  readonly title: string;
}) {
  const page = useHtmlRenderPage(props.environmentId, props.attachmentId, `Mock: ${props.title}`);
  const [size, setSize] = useState<MockSize>();
  const [width, setWidth] = useState(0);
  return (
    <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      <View style={{ height: tileMockHeight(size) }} className="overflow-hidden">
        {page.render({ nested: true, pageTouches: false, onContentSize: setSize })}
      </View>
      {tileMockCut(size, width) ? (
        <View
          pointerEvents="none"
          className="absolute bottom-1.5 left-1.5 rounded-md bg-card/90 px-1.5 py-0.5"
        >
          <Text className="font-sans text-2xs text-foreground-muted">
            Partly shown · Expand to see it all
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function VisualOptionTile(props: {
  readonly environmentId: EnvironmentId;
  readonly option: DesignOptionView;
  readonly multiSelect: boolean;
  readonly picked: boolean;
  readonly disabled: boolean;
  readonly onPick: () => void;
  readonly onExpand: () => void;
}) {
  const { option } = props;
  return (
    <View>
      <Pressable
        accessibilityRole={props.multiSelect ? "checkbox" : "radio"}
        accessibilityLabel={optionAccessibilityLabel(option)}
        accessibilityState={{ checked: props.picked, disabled: props.disabled }}
        disabled={props.disabled}
        onPress={props.onPick}
        className={cn(
          "w-full overflow-hidden rounded-2xl active:opacity-80",
          props.picked ? "border-2 border-primary" : "border border-border",
        )}
      >
        {option.mockAttachmentId === null ? null : (
          <View className="border-b border-border bg-subtle">
            <TileMock
              environmentId={props.environmentId}
              attachmentId={option.mockAttachmentId}
              title={option.title}
            />
          </View>
        )}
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
      {option.mockAttachmentId === null ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Expand ${option.title}`}
          accessibilityHint="Opens the mocks large, one at a time"
          hitSlop={6}
          onPress={props.onExpand}
          className="absolute right-2 top-2 h-9 w-9 items-center justify-center rounded-full border border-border/60 bg-card/90 active:opacity-70"
        >
          <SymbolView
            name="arrow.up.left.and.arrow.down.right"
            size={14}
            tintColorClassName="accent-icon"
            type="monochrome"
          />
        </Pressable>
      )}
    </View>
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

/** One option's mock on its own screen, stepping through the question's options. */
function VisualOptionViewer(props: {
  readonly environmentId: EnvironmentId;
  readonly question: ThreadQuestion;
  readonly options: ReadonlyArray<DesignOptionView>;
  readonly index: number;
  readonly onIndex: (index: number) => void;
  readonly chosenOptionIds: ReadonlyArray<string>;
  readonly disabled: boolean;
  readonly onPick: (optionId: string) => void;
  readonly onClose: () => void;
}) {
  const current = Math.min(Math.max(0, props.index), props.options.length - 1);
  const option = props.options[current];
  if (option === undefined) return null;
  const previous = current > 0 ? current - 1 : null;
  const next = current < props.options.length - 1 ? current + 1 : null;
  const picked = props.chosenOptionIds.includes(option.id);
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
            <View className="gap-1 px-4 pb-2">
              <View className="flex-row flex-wrap items-center gap-1">
                <OptionLabels option={option} />
              </View>
              {option.what ? (
                <Text className="font-sans text-sm leading-5 text-foreground-muted">
                  {option.what}
                </Text>
              ) : null}
            </View>
            {option.mockAttachmentId === null ? (
              <View className="flex-1 items-center justify-center">
                <Text className="font-sans text-sm text-foreground-muted">No picture</Text>
              </View>
            ) : (
              <ExpandedMock
                key={option.id}
                environmentId={props.environmentId}
                attachmentId={option.mockAttachmentId}
                title={option.title}
              />
            )}
            <View className="gap-2 px-4 pt-2 pb-3">
              <OptionReasons option={option} />
              <View className="flex-row flex-wrap items-center gap-2">
                <Button
                  label="Previous"
                  accessibilityLabel="Previous option"
                  disabled={previous === null}
                  onPress={() => previous !== null && props.onIndex(previous)}
                />
                <Button
                  label="Next"
                  accessibilityLabel="Next option"
                  disabled={next === null}
                  onPress={() => next !== null && props.onIndex(next)}
                />
                <View className="flex-1" />
                <Button
                  label={picked ? "Selected" : "Select this"}
                  accessibilityLabel={
                    picked ? `Unselect ${option.title}` : `Select ${option.title}`
                  }
                  tone={picked ? "secondary" : "primary"}
                  disabled={props.disabled}
                  onPress={() => props.onPick(option.id)}
                />
              </View>
            </View>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}

/** A grid option's SVG drawing, themed, or null when it is not one. */
function GridDrawing(props: {
  readonly template: string | undefined;
  readonly drawing: string;
  readonly variables: Readonly<Record<string, string>>;
}) {
  const ast = useMemo(() => {
    const svg = gridDrawingSvg(props.template, props.drawing, props.variables);
    if (svg === null) return null;
    try {
      return parse(svg, withoutLoadingElements);
    } catch {
      return null;
    }
  }, [props.template, props.drawing, props.variables]);
  if (ast === null) return <View className="h-10 w-10 rounded-md bg-subtle" />;
  return (
    <View className="h-10 w-10">
      <SvgAst
        ast={ast}
        override={{
          width: "100%",
          height: "100%",
          color: props.variables["--foreground"],
          accessible: false,
        }}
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
  const { variables } = useHtmlRenderTheme();
  const [width, setWidth] = useState(0);
  const [anchor, setAnchor] = useState(() =>
    Math.max(
      0,
      options.findIndex((option) => props.chosenOptionIds.includes(option.id)),
    ),
  );
  const page = gridPage({ optionCount: options.length, width, anchor });
  const shown = options.slice(page.start, page.end);
  const picked = options.filter((option) => props.chosenOptionIds.includes(option.id));
  const template = question.visual?.template;
  return (
    <View className="gap-2">
      {question.multiSelect ? (
        <Text className="font-sans text-xs text-foreground-muted">Choose any that apply</Text>
      ) : null}
      <View
        accessibilityRole={question.multiSelect ? undefined : "radiogroup"}
        accessibilityLabel={question.prompt}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        className="flex-row flex-wrap gap-2"
      >
        {shown.map((option) => {
          const chosen = props.chosenOptionIds.includes(option.id);
          return (
            <Pressable
              key={option.id}
              accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
              accessibilityLabel={optionAccessibilityLabel(option)}
              accessibilityState={{ checked: chosen, disabled: props.disabled }}
              disabled={props.disabled}
              onPress={() => props.onToggle(option.id)}
              style={{
                width: width > 0 ? (width - (page.columns - 1) * 8) / page.columns : "100%",
              }}
              className={cn(
                "min-h-[88px] items-center justify-center gap-1.5 rounded-xl px-1.5 py-2 active:opacity-70",
                chosen ? "border-2 border-primary bg-primary/10" : "border border-border bg-input",
              )}
            >
              {option.drawing === null ? (
                <View className="h-10 w-10 rounded-md bg-subtle" />
              ) : (
                <GridDrawing template={template} drawing={option.drawing} variables={variables} />
              )}
              <Text
                numberOfLines={2}
                className={cn(
                  "text-center font-sans text-xs",
                  chosen ? "text-foreground" : "text-foreground-secondary",
                )}
              >
                {option.title}
              </Text>
              {option.recommended ? (
                <View className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-adaptive-sky-600-400" />
              ) : null}
              {chosen ? (
                <View className="absolute left-1.5 top-1.5">
                  <PickIndicator picked multiSelect={question.multiSelect} />
                </View>
              ) : null}
            </Pressable>
          );
        })}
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
        {question.recommendedOptionIds.length > 0
          ? ` · Recommended: ${options
              .filter((option) => option.recommended)
              .map((option) => option.title)
              .join(", ")}`
          : ""}
      </Text>
    </View>
  );
}
