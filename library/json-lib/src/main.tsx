import ReactDOM from "react-dom/client";
import JsonViewer from "./components/JsonViewer";
import "./json.css";

document.addEventListener("contextmenu", (e) => e.preventDefault());

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <JsonViewer theme="dark" />
);
