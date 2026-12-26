import { useState } from 'react';
import TitleBar from './components/TitleBar';
import FileExplorer from './components/FileExplorer';
import type { Theme } from './components/Toolbar';
import './App.css';

export default function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return (localStorage.getItem('fe-theme') as Theme) ?? 'dark'; } catch { return 'dark'; }
  });

  return (
    <div className="app-container" data-theme={theme}>
      <TitleBar />
      <FileExplorer onFileOpen={(path) => console.log('Open:', path)} onThemeChange={setTheme} />
    </div>
  );
}
