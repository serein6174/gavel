// Markdown 编辑：左边编辑、右边预览
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { Markdown } from './Markdown.tsx';

const theme = EditorView.theme({
  '&': { backgroundColor: 'var(--color-bg)', color: 'var(--color-ink)', height: '100%', fontSize: '12.5px' },
  '.cm-content': { fontFamily: 'var(--font-mono)', caretColor: 'var(--color-accent)' },
  '.cm-gutters': { backgroundColor: 'var(--color-bg)', color: 'var(--color-mute)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--color-ink) 4%, transparent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--color-ink) 14%, transparent) !important' },
});

export function Editor({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="grid h-full min-h-0 grid-cols-2">
      <div className="min-h-0 overflow-hidden border-r border-line">
        <CodeMirror value={value} onChange={onChange} height="100%" className="h-full" theme={theme} extensions={[markdown(), EditorView.lineWrapping]} basicSetup={{ foldGutter: false }} />
      </div>
      <div className="min-h-0 overflow-y-auto px-6 py-5"><Markdown text={value} /></div>
    </div>
  );
}
