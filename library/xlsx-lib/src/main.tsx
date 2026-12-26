import ReactDOM from "react-dom/client";
import XlsxViewer from "./components/XlsxViewer";
import "./xlsx.css";

document.addEventListener("contextmenu", (e) => e.preventDefault());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <XlsxViewer theme="dark" />
);
