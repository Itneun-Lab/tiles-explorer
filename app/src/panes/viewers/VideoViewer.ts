// CSS 를 컴포넌트와 같은 lazy 청크에 묶기 위한 래퍼 — 동영상 뷰어를 처음 열 때만 로드.
import "video-lib/styles.css";
import { VideoViewer } from "video-lib";
export default VideoViewer;
