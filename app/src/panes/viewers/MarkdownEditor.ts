// CSS 를 컴포넌트와 같은 lazy 청크에 묶기 위한 래퍼 — 마크다운/텍스트 뷰를 처음 열 때만 로드.
import "markdown-lib/styles.css";
import { MarkdownEditor } from "markdown-lib";
export default MarkdownEditor;
