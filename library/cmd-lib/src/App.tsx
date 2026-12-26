import { useState } from "react";
import TitleBar from "./components/TitleBar";
import CmdShell from "./components/CmdShell";
import type { Theme } from "./components/CmdShell";
import "./App.css";

function readTheme(): Theme {
  try {
    return (localStorage.getItem("cm-theme") as Theme) ?? "dark";
  } catch {
    return "dark";
  }
}

export default function App() {
  const [theme, setTheme] = useState<Theme>(readTheme);

  return (
    <div className="app-container" data-theme={theme}>
      <TitleBar title="명령 프롬프트" />
      <CmdShell
        onThemeChange={setTheme}
        theme={theme}
      />
    </div>
  );
}
