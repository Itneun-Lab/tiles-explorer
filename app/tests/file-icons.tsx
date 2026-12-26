import {createRoot} from 'react-dom/client';
import {FileIcon} from '../../library/file-explorer-lib/src/icons';
import {FILE_KIND_TABLES, fileKind, extensionOf} from '../../library/file-explorer-lib/src/lib/fileKinds';
import '../../library/_inkgreen/inkgreen-theme.css';
import '../../library/file-explorer-lib/src/explorer.css';

// Contact sheet of the explorer file icons: every mapped name at 16 and 36 px, in a dark and a light
// theme, and one icon of each kind at 64 and 256 px. For looking at, and for the `file icons` case.
const samples: string[] = [
  'App.sln', 'App.csproj', 'Program.cs', 'notes.qqq',
  ...Object.keys(FILE_KIND_TABLES.extensions).map(ext => `file.${ext.replace(/_/g, '-')}`),
  ...Object.keys(FILE_KIND_TABLES.names),
  ...FILE_KIND_TABLES.endings.map(([ending]) => `x${ending}`),
  'README.md', 'LICENSE', '.env.local', 'Dockerfile.dev', 'tsconfig.app.json', 'appsettings.json',
];
const kindOf = (name: string) => fileKind(name, extensionOf(name))?.kind ?? 'document';
const showcase = ['App.sln', 'App.csproj', 'Program.cs', 'App.nupkg', 'site.pem', 'win.iso', '.gitignore', 'Dockerfile', 'Cargo.lock', 'web.config',
  'photo.jpg', 'movie.mp4', 'song.mp3', 'a.zip', 'setup.exe', 'App.dll', '보고서.hwp', 'notes.qqq'];

function Panel({theme}: {theme: string}) {
  return (
    <section data-theme={theme} style={{background: 'var(--w-bg)', color: 'var(--w-text1)', padding: 12, font: '11px sans-serif'}}>
      <h3 style={{margin: '0 0 8px'}}>{theme}</h3>
      <div style={{display: 'flex', gap: 10, alignItems: 'flex-end', marginBottom: 12}}>
        {['App.sln', 'App.csproj', 'Program.cs'].map(name => <span key={name} style={{display: 'inline-flex', alignItems: 'center', gap: 4}}><FileIcon size={16} name={name} extension={extensionOf(name)} />{name}</span>)}
      </div>
      <div style={{display: 'grid', gridTemplateColumns: 'repeat(auto-fill, 150px)', gap: '3px 8px'}}>
        {samples.map(name => (
          <div key={name} data-sample={name} data-kind={kindOf(name)} style={{display: 'flex', alignItems: 'center', gap: 5, overflow: 'hidden', whiteSpace: 'nowrap'}}>
            <FileIcon size={16} name={name} extension={extensionOf(name)} />
            <FileIcon size={36} name={name} extension={extensionOf(name)} />
            <span>{name}</span>
          </div>
        ))}
      </div>
      <div style={{display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 12, alignItems: 'flex-end'}}>
        {showcase.map(name => <FileIcon key={name} size={64} name={name} extension={extensionOf(name)} />)}
      </div>
    </section>
  );
}

document.body.style.margin = '0';
createRoot(document.getElementById('root')!).render(
  <div>
    <Panel theme="ink" />
    <Panel theme="githublight" />
    <section data-theme="ink" id="large" style={{background: 'var(--w-bg)', padding: 12, display: 'flex', flexWrap: 'wrap', gap: 12}}>
      {['App.sln', 'App.csproj', 'App.nupkg', 'site.pem', 'win.iso', '.gitignore', 'Dockerfile', 'Cargo.lock', 'web.config'].map(name => <FileIcon key={name} size={256} name={name} extension={extensionOf(name)} />)}
    </section>
  </div>,
);
(window as any).iconSheet = {samples, showcase};
