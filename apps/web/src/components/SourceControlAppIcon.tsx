// The sign-in app's own icon, as GitHub shows the "Weavewing for GitHub" app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/weave-black-web-apple-touch-180.png";

export function SourceControlAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
