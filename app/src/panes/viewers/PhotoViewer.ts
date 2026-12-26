// CSS 를 컴포넌트와 같은 lazy 청크에 묶기 위한 래퍼 — 사진 뷰어를 처음 열 때만 로드.
import "photo-lib/styles.css";
import { PhotoViewer } from "photo-lib";
export default PhotoViewer;
