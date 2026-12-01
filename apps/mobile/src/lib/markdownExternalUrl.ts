export function canOpenMarkdownExternalUrl(url: string): boolean {
  return /^(?:https?:\/\/|mailto:)/i.test(url);
}
