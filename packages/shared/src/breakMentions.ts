const MENTION = /[\p{Sc}@]|(?<=^|\s)\/(?=[^\s/]+(?:\s|$))|(?:weave|t3)-(?:context|thread)(?=:)/giu;

/**
 * Text someone else wrote, for a prompt: invisible characters on both sides of each sign that would
 * make a skill, command, file, chat or goal out of it. The composer needs the one before the sign,
 * and provider CLIs, which also find a sign inside a word, need the one after it.
 */
export const breakMentions = (text: string): string => text.replace(MENTION, "\u2060$&\u2060");
