import type { GroupTrackerLink } from "@weave/contracts";

export function TrackerLink({ link }: { link: GroupTrackerLink }) {
  return link.url && /^https?:\/\//i.test(link.url) ? (
    <a className="underline" href={link.url} target="_blank" rel="noopener noreferrer">
      {link.key}
    </a>
  ) : (
    <span>{link.key}</span>
  );
}
