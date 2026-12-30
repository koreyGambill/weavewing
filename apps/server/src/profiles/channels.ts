import type { ChannelProfiles, ProfileId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Fragment } from "effect/sql/Statement";

export const ALERTS_ID = "00000000-0000-4000-8000-000000000001";

/**
 * Whether the agents of a profile read and write a channel. Without a row it belongs to the first
 * profile, which has no id where homes are stored. Every profile's agents may raise an alert.
 */
export const belongsTo = (
  sql: SqlClient.SqlClient,
  channelId: Fragment,
  home: ProfileId | undefined,
) => {
  const party = (named: Fragment) => sql`EXISTS (
    SELECT 1 FROM channel_profiles AS party WHERE party.channel_id = ${channelId}
      AND (party.party_kind = 'all' OR (party.party_kind = 'profile' AND ${named})))`;
  return home === undefined
    ? sql`(${channelId} = ${ALERTS_ID} OR ${party(sql`party.party_id IN (SELECT profile_id FROM profiles WHERE is_first = 1)`)}
        OR NOT EXISTS (SELECT 1 FROM channel_profiles WHERE channel_id = ${channelId}))`
    : sql`(${channelId} = ${ALERTS_ID} OR ${party(sql`party.party_id = ${home}`)})`;
};

/** Whether a post from another profile may wake the listening thread that `home` has in a channel. */
export const wakesAcross = (
  sql: SqlClient.SqlClient,
  channelId: Fragment,
  home: ProfileId | undefined,
) => sql`EXISTS (SELECT 1 FROM channel_profiles AS party
    WHERE party.channel_id = ${channelId} AND party.listener_wakes = 1
      AND (party.party_kind = 'all' OR (party.party_kind = 'profile' AND ${
        home === undefined
          ? sql`party.party_id IN (SELECT profile_id FROM profiles WHERE is_first = 1)`
          : sql`party.party_id = ${home}`
      })))`;

/** The parties of a channel as one JSON list, for the user's page. */
export const partiesJson = (sql: SqlClient.SqlClient, channelId: Fragment) =>
  sql`(SELECT json_group_array(json_object('kind', party_kind, 'id', party_id))
    FROM channel_profiles WHERE channel_id = ${channelId})`;

/** Stores whom a channel belongs to. Fails to store a profile that does not exist. */
export const storeParties = Effect.fn("profiles.storeChannelParties")(function* (
  sql: SqlClient.SqlClient,
  channelId: string,
  profiles: ChannelProfiles,
) {
  const known =
    profiles.kind === "all"
      ? []
      : yield* sql<{ readonly id: ProfileId; readonly is_first: number }>`
          SELECT profile_id AS id, is_first FROM profiles
          WHERE ${sql.in("profile_id", profiles.ids)}`;
  if (profiles.kind === "profiles" && known.length !== new Set(profiles.ids).size) return false;
  // The user sets the switch for the whole channel, so a new party gets what the others have.
  const [switched] = yield* sql<{ readonly wakes: number | null }>`
    SELECT min(listener_wakes) AS wakes FROM channel_profiles WHERE channel_id = ${channelId}`;
  const wakes = switched?.wakes ?? 1;
  yield* sql`DELETE FROM channel_profiles WHERE channel_id = ${channelId} AND ${
    profiles.kind === "all"
      ? sql`party_kind <> 'all'`
      : sql`NOT (party_kind = 'profile' AND ${sql.in("party_id", profiles.ids)})`
  }`;
  if (profiles.kind === "all")
    yield* sql`INSERT INTO channel_profiles (channel_id, party_kind, party_id, listener_wakes)
      VALUES (${channelId}, 'all', '', ${wakes}) ON CONFLICT DO NOTHING`;
  for (const { id } of known)
    yield* sql`INSERT INTO channel_profiles (channel_id, party_kind, party_id, listener_wakes)
      VALUES (${channelId}, 'profile', ${id}, ${wakes}) ON CONFLICT DO NOTHING`;
  return true;
});

/**
 * The home of what the server itself says about a channel, such as a reminder of a post the user
 * marked: the first of its profiles. Undefined is the first profile of all.
 */
export const channelOwner = Effect.fn("profiles.channelOwner")(function* (
  sql: SqlClient.SqlClient,
  channelId: string,
) {
  const [owner] = yield* sql<{ readonly id: ProfileId; readonly is_first: number }>`
    SELECT profile.profile_id AS id, profile.is_first FROM channel_profiles AS party
    JOIN profiles AS profile ON party.party_kind = 'all'
      OR (party.party_kind = 'profile' AND party.party_id = profile.profile_id)
    WHERE party.channel_id = ${channelId}
    ORDER BY profile.is_first DESC, profile.sort_order, profile.profile_id LIMIT 1`;
  return owner === undefined || owner.is_first === 1 ? undefined : owner.id;
});
