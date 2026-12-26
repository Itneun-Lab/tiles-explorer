import WindowTitleBar from "shared-ui";

export default function TitleBar({ title }: { title?: string }) {
  return <WindowTitleBar title={title ?? "사진 뷰어"} classPrefix="pv" />;
}
