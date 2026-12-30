export function truncate(text: string, maxLength = 50): string {
  const trimmed = text.trim();
  const characters = Array.from(trimmed);
  if (characters.length <= maxLength) {
    return trimmed;
  }

  return `${characters.slice(0, maxLength).join("")}...`;
}

/** At most `maxLength` characters, ending at a whole word unless that would lose most of them. */
export function truncateAtWord(text: string, maxLength: number): string {
  const trimmed = text.trim();
  const characters = Array.from(trimmed);
  if (characters.length <= maxLength) return trimmed;

  const cut = characters.slice(0, maxLength - 1).join("");
  const endsWord = /\s/u.test(characters[maxLength - 1] ?? "");
  const words = (endsWord ? cut : cut.replace(/\S+$/u, "")).replace(/[\s,;:]+$/u, "");
  return `${words.length >= maxLength / 2 ? words : cut}…`;
}
