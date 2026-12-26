// CSS 를 컴포넌트와 같은 lazy 청크에 묶기 위한 래퍼 — 도움말을 처음 열 때만 로드.
//
// 도움말 본문 스타일(.cm-help-*)은 cmd-lib 의 terminal.css 에 있는데, 앱에서
// 그 CSS 를 import 하는 곳은 CmdPane 하나뿐이었다. 그래서 터미널 패널을 한 번도
// 열지 않은 세션에서 F1 팝업이나 Help 패널을 열면 **본문이 무스타일로** 그려졌다
// (앱 CSS 는 .help-popup 같은 바깥 껍데기만 정의한다). 두 진입점 모두 이 래퍼를
// 쓰게 해서 CSS 가 도움말 청크에 반드시 동승하도록 한다.
import "cmd-lib/styles.css";
import { CommandHelp, type CommandHelpProps } from "cmd-lib";
import { APP_SHORTCUTS } from "../../state/appShortcuts";

const extra = [APP_SHORTCUTS];
// The app's own shortcuts come first, before the terminal commands.
export default function AppCommandHelp(props: CommandHelpProps) {
  return <CommandHelp {...props} extraCategories={extra} />;
}
