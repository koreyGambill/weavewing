import type {
  BranchNamingOptions,
  ChatAttachment,
  ModelSelection,
  ProjectId,
  ProviderDriverKind,
  PullRequestReviewGuide,
  TextGenerationError,
  MonitoringReviewOutput,
  MonitoringAssessment,
} from "@weave/contracts";
import type * as Effect from "effect/Effect";

import type { TextGenerationPolicy } from "./textGenerationPolicy.ts";
import type { ThreadTitleForkSource } from "./textGenerationPrompts.ts";

export interface CommitMessageGenerationInput {
  cwd: string;
  branch: string | null;
  stagedSummary: string;
  stagedPatch: string;
  includeBranch?: boolean;
  policy?: TextGenerationPolicy | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface CommitMessageGenerationResult {
  subject: string;
  body: string;
  branch?: string | undefined;
}

export interface PrContentGenerationInput {
  cwd: string;
  baseBranch: string;
  headBranch: string;
  commitSummary: string;
  diffSummary: string;
  diffPatch: string;
  changeRequestTemplate?: string | undefined;
  threadContext?: string | undefined;
  policy?: TextGenerationPolicy | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface PrContentGenerationResult {
  title: string;
  body: string;
}

export interface BranchNameGenerationInput {
  naming?: BranchNamingOptions | undefined;
  cwd: string;
  message: string;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface BranchNameGenerationResult {
  branch: string;
}

export interface ThreadTitleGenerationInput {
  linkedContext?: string | undefined;
  cwd: string;
  message: string;
  projectTitle?: string | undefined;
  previousTitle?: string | undefined;
  forkSource?: ThreadTitleForkSource | undefined;
  attachments?: ReadonlyArray<ChatAttachment> | undefined;
  instructions?: string | undefined;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
}

export interface ThreadTitleGenerationResult {
  title: string;
  needsRefinement?: boolean | undefined;
}

export interface ReviewGuideStackLayer {
  readonly number: number;
  readonly title: string | null;
  readonly headSha: string | null;
  readonly state: "open" | "closed" | "merged";
}

export interface PullRequestReviewGuideGenerationInput {
  number: number;
  title: string;
  description: string;
  baseBranch: string;
  baseCommit: string;
  settledReview: string;
  instructions?: string | undefined;
  stack?: ReadonlyArray<ReviewGuideStackLayer> | undefined;
}

export type ReviewGuideGenerationInput = (
  | PullRequestReviewGuideGenerationInput
  | { title: string; patch: string; instructions?: string | undefined }
) & {
  cwd: string;
  modelSelection: ModelSelection;
  projectId?: ProjectId | null | undefined;
};

export type ReviewGuideGenerationResult = Omit<
  PullRequestReviewGuide,
  "headSha" | "generatedAt" | "modelSelection"
>;

export interface TranscriptionPostProcessingInput {
  cwd: string;
  prompt: string;
  modelSelection: ModelSelection;
}

export interface TranscriptionPostProcessingResult {
  transcription: string;
}

export interface MessageSummaryGenerationInput {
  cwd: string;
  purpose?: "handoff";
  /** The source label, such as "Report from child thread". */
  source: string;
  message: string;
  modelSelection: ModelSelection;
  onCost?: (costUsd: number) => void;
}

export interface ProviderTextGeneration {
  /** Generate structured data in a fresh session with tools and local instructions disabled. */
  readonly generateToolFreeText?: (input: {
    readonly cwd: string;
    readonly systemPrompt: string;
    readonly prompt: string;
    readonly outputSchema: Readonly<Record<string, unknown>>;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<unknown, TextGenerationError>;

  /** Summarize a bounded native conversation in an isolated, non-persistent provider request. */
  readonly generateNativeHandoffSummary?: (input: {
    readonly cwd: string;
    readonly sourceDriver: ProviderDriverKind;
    readonly nativeSessionId: string;
    readonly nativeTurnId: string;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<{ readonly summary: string }, TextGenerationError>;
  readonly generateMessageSummary?: (
    input: MessageSummaryGenerationInput,
  ) => Effect.Effect<{ readonly summary: string }, TextGenerationError>;
  readonly generateMonitoringAssessment?: (input: {
    readonly cwd: string;
    readonly prompt: string;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<MonitoringAssessment, TextGenerationError>;
  readonly generateMonitoringReview?: (input: {
    readonly onCost?: (costUsd: number) => void;
    readonly maxOutputTokens?: number;
    readonly maxBudgetUsd?: number;
    readonly cwd: string;
    readonly prompt: string;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<MonitoringReviewOutput & { readonly costUsd?: number }, TextGenerationError>;
  readonly generateTranscriptionPostProcessing: (
    input: TranscriptionPostProcessingInput,
  ) => Effect.Effect<TranscriptionPostProcessingResult, TextGenerationError>;

  readonly generateCommitMessage: (
    input: CommitMessageGenerationInput,
  ) => Effect.Effect<CommitMessageGenerationResult, TextGenerationError>;

  readonly generatePrContent: (
    input: PrContentGenerationInput,
  ) => Effect.Effect<PrContentGenerationResult, TextGenerationError>;

  readonly generateBranchName: (
    input: BranchNameGenerationInput,
  ) => Effect.Effect<BranchNameGenerationResult, TextGenerationError>;

  readonly generateThreadTitle: (
    input: ThreadTitleGenerationInput,
  ) => Effect.Effect<ThreadTitleGenerationResult, TextGenerationError>;

  readonly generateReviewGuide: (
    input: ReviewGuideGenerationInput,
  ) => Effect.Effect<ReviewGuideGenerationResult, TextGenerationError>;
}
