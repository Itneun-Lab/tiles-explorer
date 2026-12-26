import WindowTitleBar from "shared-ui";

export default function TitleBar({ title }: { title?: string }) {
  return <WindowTitleBar title={title ?? "비디오 플레이어"} classPrefix="vl" />;
}
