/** What becomes of a table's rows when a deleted thread is erased for good. */
type Fate =
  /** Names the column with the thread's id. Several columns mean any of them. */
  | { readonly erased: string | ReadonlyArray<string> }
  /** As above, except for rows that only hold what was used. `keptSpend` makes them. */
  | { readonly erased: "thread_id"; readonly but: string }
  /** Keeps the row without its words, so that late messages still find "deleted". */
  | { readonly emptied: string; readonly but: string }
  /** Is cleaned by the triggers or the work of another table. */
  | { readonly follows: string }
  | { readonly stays: string };

const byThread = { erased: "thread_id" } as const;
const SPENT = { ...byThread, but: "what each turn used, for spending and limits" } as const;
const LIMITS = { ...byThread, but: "who started what, for the limits of an automation" } as const;
const SEARCH = { follows: "orchestration_v2_projection_messages" } as const;
const GOALS = { stays: "belongs to a goal, an arc or a folder, which outlive their threads" };
const CHANNELS = { stays: "a post and its answers belong to the channel" };
const AUTOMATIONS = { stays: "belongs to an automation, not to the threads it started" };
const WEBHOOKS = { stays: "came from outside and belongs to an automation" };
const DEVICES = { stays: "is about devices and their sign-ins" };
const SCRIPTS = { stays: "is about the user's scripts" };
const NO_WORDS = { stays: "holds ids, numbers and fingerprints only" };
const ITSELF = { stays: "is the database's own" };

/**
 * Every table and whether it holds a thread's words. A new table fails the test beside this file
 * until somebody decides. `ThreadEraser` works through it.
 */
export const THREAD_ERASURE: Readonly<Record<string, Fate>> = {
  // What was said and done in the thread.
  orchestration_v2_projection_messages: LIMITS,
  orchestration_v2_projection_turn_items: byThread,
  orchestration_v2_projection_plans: byThread,
  orchestration_v2_projection_runtime_requests: byThread,
  orchestration_v2_projection_subagents: LIMITS,
  orchestration_v2_projection_runs: LIMITS,
  orchestration_v2_projection_run_attempts: LIMITS,
  orchestration_v2_projection_nodes: byThread,
  orchestration_v2_projection_provider_turns: SPENT,
  orchestration_v2_projection_provider_threads: SPENT,
  orchestration_v2_projection_provider_sessions: byThread,
  orchestration_v2_projection_provider_session_bindings: byThread,
  orchestration_v2_projection_checkpoints: byThread,
  orchestration_v2_projection_checkpoint_scopes: {
    stays: "holds ids and a folder, by which the clean-up finds the checkpoints in Git",
  },
  orchestration_v2_projection_context_handoffs: byThread,
  orchestration_v2_projection_context_transfers: {
    emptied: "target_thread_id",
    but: "ids, by which forks find the history they show",
  },
  orchestration_v2_projection_comments: byThread,
  orchestration_v2_projection_comment_entries: byThread,
  orchestration_v2_projection_comment_bases: byThread,
  orchestration_v2_projection_development_environment_usage: byThread,
  orchestration_v2_turn_item_positions: byThread,
  orchestration_v2_projection_turn_item_counts: {
    follows: "orchestration_v2_projection_turn_items",
  },
  orchestration_v2_projection_threads: { emptied: "thread_id", but: "ids, times and deleted_at" },
  orchestration_events: {
    emptied: "stream_id",
    but: "that it was created and deleted, the newest, as the thread's last number, and what a turn without totals used",
  },
  orchestration_v2_effect_outbox: {
    emptied: "thread_id",
    but: "that a job failed, which keeps the thread's worktree",
  },
  orchestration_v2_thread_launch_workflows: {
    emptied: "thread_id",
    but: "the command, which must not start the thread again",
  },
  orchestration_v2_command_receipts: NO_WORDS,

  // Found again through search, links, bookmarks and pins.
  orchestration_v2_message_search: SEARCH,
  orchestration_v2_message_search_config: SEARCH,
  orchestration_v2_message_search_data: SEARCH,
  orchestration_v2_message_search_docsize: SEARCH,
  orchestration_v2_message_search_idx: SEARCH,
  link_mentions: SEARCH,
  link_index_pending: SEARCH,
  link_index_state: ITSELF,
  message_bookmarks: byThread,
  message_follow_ups: byThread,
  message_summary_attempts: byThread,
  library_pins: byThread,

  // Kept beside the thread.
  thread_record_revisions: byThread,
  thread_record_inheritance: byThread,
  thread_record_prompt_deliveries: NO_WORDS,
  decision_prompt_deliveries: NO_WORDS,
  pending_provider_switches: byThread,
  mcp_app_model_context: byThread,
  provider_session_runtime: byThread,
  monitoring_findings: byThread,
  monitoring_review_watermarks: byThread,
  orchestration_goal_updates: byThread,
  orchestration_goal_update_deliveries: byThread,
  // An event about the thread that an automation still waits to act on.
  scheduled_task_event_subjects: { erased: "subject" },
  storage_cleanup_removals: {
    emptied: "thread_id",
    but: "the folder that is still being removed, without the thread's title",
  },
  thread_reply_requests: NO_WORDS,

  // From before the present storage. Whatever was imported may still be here as well.
  projection_threads: byThread,
  projection_thread_messages: byThread,
  projection_thread_sessions: byThread,
  projection_thread_pull_requests: byThread,
  orchestration_v2_events: byThread,
  orchestration_command_receipts: NO_WORDS,
  orchestration_v2_legacy_imports: {
    stays: "says that the thread was imported, or the next start would bring it back",
  },

  // Words that others hold.
  decisions: { stays: "a decision counts for a project or for everything, whoever wrote it down" },
  notifications: CHANNELS,
  channels: CHANNELS,
  channel_listeners: CHANNELS,
  channel_page_removals: CHANNELS,
  channel_profiles: CHANNELS,
  channel_replies: CHANNELS,
  channel_wakes: CHANNELS,
  incidents: CHANNELS,
  standard_channels: CHANNELS,
  orchestration_group_events: GOALS,
  orchestration_group_membership_projection: GOALS,
  orchestration_group_projection: GOALS,
  orchestration_initiative_history: GOALS,
  scheduled_tasks: {
    stays: "is an automation. One that is bound to the thread already goes when it is deleted",
  },
  scheduled_task_runs: AUTOMATIONS,
  scheduled_task_event_cursors: AUTOMATIONS,
  scheduled_task_event_fires: AUTOMATIONS,
  scheduled_task_webhook_deliveries: WEBHOOKS,
  scheduled_task_webhook_pending: WEBHOOKS,
  scheduled_task_webhook_replay_keys: WEBHOOKS,

  // Nothing of a thread.
  auth_pairing_links: DEVICES,
  auth_sessions: DEVICES,
  connection_attempts: DEVICES,
  peer_environment_links: DEVICES,
  profiles: { stays: "is about the user's profiles" },
  profile_moves: NO_WORDS,
  projection_projects: { stays: "a project outlives its threads" },
  pull_request_files_viewed: { stays: "is about a pull request" },
  pull_request_review_guides: { stays: "is about a pull request" },
  script_entries: SCRIPTS,
  script_folders: SCRIPTS,
  script_runs: SCRIPTS,
  orchestration_v2_projection_metadata: NO_WORDS,
  effect_sql_migrations: ITSELF,
  sqlite_sequence: ITSELF,
};
