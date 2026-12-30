import * as Context from "effect/Context";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";

import {
  PullRequestReviewGuide,
  ThreadPullRequestKey,
  type OrchestrationV2InternalCommand,
} from "@weave/contracts";

import { makeStoreReads } from "../profiles/homes.ts";
import {
  PersistenceDecodeError,
  PersistenceSqlError,
  type PullRequestReviewGuideRepositoryError,
} from "./Errors.ts";

const GuideRow = Schema.Struct({
  guide: Schema.fromJsonString(PullRequestReviewGuide),
});

export class PullRequestReviewGuideRepository extends Context.Service<
  PullRequestReviewGuideRepository,
  {
    readonly get: (
      key: ThreadPullRequestKey,
    ) => Effect.Effect<
      Option.Option<PullRequestReviewGuide>,
      PullRequestReviewGuideRepositoryError
    >;
    readonly put: (
      key: ThreadPullRequestKey,
      guide: PullRequestReviewGuide,
    ) => Effect.Effect<void, PullRequestReviewGuideRepositoryError>;
    readonly hasProfiles: Effect.Effect<boolean, PullRequestReviewGuideRepositoryError>;
  }
>()("weave/persistence/PullRequestReviewGuides/PullRequestReviewGuideRepository") {}

const encodeGuide = Schema.encodeEffect(Schema.fromJsonString(PullRequestReviewGuide));

type GuideRevision = Extract<
  OrchestrationV2InternalCommand,
  { readonly type: "comment-base.rebuild.complete" }
>["guideRevisions"][number];

/** Writes a revision only while the guide is still the version used to generate it. */
export const replaceCurrentReviewGuide = Effect.fn(
  "PullRequestReviewGuideRepository.replaceCurrent",
)(function* ({ host, repository, number, expected, revised }: GuideRevision) {
  const sql = yield* SqlClient.SqlClient;
  const before = yield* encodeGuide(expected);
  const after = yield* encodeGuide(revised);
  const rows = yield* sql`
      UPDATE pull_request_review_guides
      SET guide_json = ${after}
      WHERE host = ${host} AND repository = ${repository} AND number = ${number}
        AND guide_json = ${before}
      RETURNING number
    `;
  return rows.length === 1;
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const findGuide = SqlSchema.findOneOption({
    Request: ThreadPullRequestKey,
    Result: GuideRow,
    execute: ({ host, repository, number }) =>
      sql`
        SELECT guide_json AS "guide"
        FROM pull_request_review_guides
        WHERE host = ${host} AND repository = ${repository} AND number = ${number}
      `,
  });

  const store = PullRequestReviewGuideRepository.of({
    get: Effect.fn("PullRequestReviewGuideRepository.get")(function (key) {
      return findGuide(key).pipe(
        NodeSqliteClient.readOnly,
        Effect.map(Option.map((row) => row.guide)),
        Effect.mapError((cause) =>
          Schema.isSchemaError(cause)
            ? PersistenceDecodeError.fromSchemaError("PullRequestReviewGuide", cause)
            : new PersistenceSqlError({ operation: "getPullRequestReviewGuide", cause }),
        ),
      );
    }),
    put: Effect.fn("PullRequestReviewGuideRepository.put")(function (key, guide) {
      return encodeGuide(guide).pipe(
        Effect.mapError((cause) =>
          PersistenceDecodeError.fromSchemaError("PullRequestReviewGuide", cause),
        ),
        Effect.flatMap((guideJson) =>
          sql`
            INSERT INTO pull_request_review_guides (host, repository, number, guide_json)
            VALUES (${key.host}, ${key.repository}, ${key.number}, ${guideJson})
            ON CONFLICT (host, repository, number) DO UPDATE SET guide_json = excluded.guide_json
          `.pipe(
            Effect.mapError(
              (cause) => new PersistenceSqlError({ operation: "putPullRequestReviewGuide", cause }),
            ),
          ),
        ),
        Effect.asVoid,
      );
    }),
    hasProfiles: sql`SELECT 1 FROM profiles LIMIT 1`.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows.length > 0),
      Effect.mapError((cause) => new PersistenceSqlError({ operation: "hasProfiles", cause })),
    ),
  });
  const failed = (cause: unknown) => new PersistenceSqlError({ operation: "readHomes", cause });
  return makeStoreReads(sql, failed).declareStore(store, {
    checksItself: { "belongs to a pull request, which all profiles read": ["get", "put"] },
    ofNobody: ["hasProfiles"],
  });
});

export const layer = Layer.effect(PullRequestReviewGuideRepository, make);
