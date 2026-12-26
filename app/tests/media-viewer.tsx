import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MediaViewer from '../src/panes/viewers/MediaViewer';
import type { Theme } from '../src/state/theme';
import '../src/App.css';

const qa = window as any;
const photo = '/tests/.fixtures/viewer-photo.svg';
const image = (name: string) => ({name, path: `Q:\\QA\\${name}`, width:1600, height:1000, isGif:false, modifiedMs:0});
qa.mediaQA = { calls: [], forbidden: [], current: '', setActive: null };
qa.__TAURI_INTERNALS__ = {
  convertFileSrc(path: string) {
    if (/\.srt$|\.vtt$/i.test(path)) return '/tests/.fixtures/missing-subtitles';
    return /\.mp4$/i.test(path) ? '/tests/.fixtures/viewer-video.mp4' : photo;
  },
  async invoke(command: string) {
    qa.mediaQA.calls.push(command);
    if (command === 'list_images') return [image('01.png'),image('03.png')];
    if (command === 'list_videos') return [{...image('02.mp4'),ext:'mp4'}];
    qa.mediaQA.forbidden.push(command);
    throw Error('OS action prohibited in viewer QA: '+command);
  },
};
document.body.style.margin='0';
function Host() {
  const [active,setActive]=useState(true);
  const [theme,setTheme]=useState<Theme>('light');
  Object.assign(qa.mediaQA,{setActive,setTheme});
  return <div id="panel" className="app-shell" data-theme={theme} style={{width:700,height:500,display:'flex',marginTop:70}}>
    <MediaViewer initialFile="Q:\QA\01.png" active={active} linkedPreview theme={theme} onCurrentFileChange={path=>{qa.mediaQA.current=path;}} />
  </div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Host /></StrictMode>);
