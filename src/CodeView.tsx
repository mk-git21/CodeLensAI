import { useLayoutEffect, useRef } from 'react'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api'
import 'monaco-editor/esm/vs/editor/editor.all.js'
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker.js?worker'
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker.js?worker'
import 'monaco-editor/esm/vs/language/json/monaco.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/csharp/csharp.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/markdown/markdown.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/html/html.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/css/css.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/lua/lua.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/xml/xml.contribution.js'
import 'monaco-editor/esm/vs/basic-languages/yaml/yaml.contribution.js'
import type { Block, HoverTarget, Pair } from '../electron/types'
import { reviewLines } from './reviewLines'
import './codeview.css'

window.MonacoEnvironment = {
  getWorker: (_, label) => label === 'json' ? new JsonWorker() : new EditorWorker()
}

monaco.editor.defineTheme('codelens-light', {
  base: 'vs', inherit: true, rules: [],
  colors: {
    'editor.background': '#ffffff', 'editor.foreground': '#212c3d',
    'editorLineNumber.foreground': '#98a3b4', 'editorLineNumber.activeForeground': '#56677e',
    'editor.lineHighlightBackground': '#f3f7fc', 'editor.selectionBackground': '#bddcff',
    'diffEditor.insertedLineBackground': '#e4f9eb', 'diffEditor.removedLineBackground': '#ffe8e8',
    'diffEditor.insertedTextBackground': '#89e8ac61', 'diffEditor.removedTextBackground': '#ff9e9e66'
  }
})

type Location = Pick<HoverTarget, 'line' | 'side'>
type Props = {
  path: string
  pair: Pair
  blocks: Block[]
  editing: boolean
  split: boolean
  goTo: Location | null
  onHover: (target: HoverTarget | null) => void
  onEdit: (text: string) => void
  onSave: () => void
  onPosition: (line: number, column: number) => void
  highlight?: HoverTarget
}

function includesLine(b: Block, line: number, side: Location['side']) {
  return side === 'old' ? line >= b.oldStart && line < b.oldStart + b.oldCount
                        : line >= b.newStart && line < b.newStart + b.newCount
}

function highlights(blocks: Block[], editing: boolean, lineCount: number) {
  const marks: monaco.editor.IModelDeltaDecoration[] = []
  let removed = 0
  function add(start: number, count: number, kind: 'added' | 'removed' | 'modified') {
    const style = 'cl-' + kind
    const line = Math.min(start, lineCount)
    const color = {added: '#38b36d', removed: '#ef6767', modified: '#5597e9'}[kind]
    marks.push({
      range: new monaco.Range(line, 1, line + Math.max(0, count - 1), 1),
      options: {
        isWholeLine: true,
        className: editing ? undefined : style,
        lineNumberClassName: editing ? undefined : style + '-number',
        linesDecorationsClassName: editing ? style + '-marker' + (start > line ? ' at-end' : '') : undefined,
        overviewRuler: {color, position: monaco.editor.OverviewRulerLane.Right}
      }
    })
  }
  for (const block of blocks) {
    if (editing) {
      add(block.newStart, block.newCount, !block.newCount ? 'removed' : block.oldCount ? 'modified' : 'added')
    } else {
      if (block.oldCount) add(block.newStart + removed, block.oldCount, 'removed')
      removed += block.oldCount
      if (block.newCount) add(block.newStart + removed, block.newCount, 'added')
    }
  }
  return marks
}

const mouse = monaco.editor.MouseTargetType

export default function CodeView(props: Props) {
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const jump = useRef<(to: Location) => void>(null)
  const highlightWord = useRef<(h?:HoverTarget) => void>(null)
  const updateMarks = useRef<() => void>(null)
  const cursor = useRef<Location>(null)
  const {path, editing, pair, goTo, blocks} = props
  const split = props.split && !editing
  useLayoutEffect(() => { latest.current = props })

  // Only a different document, snapshot or display mode needs new Monaco models.
  useLayoutEffect(() => {
    const root = host.current!
    const inline = !editing && !split ? reviewLines(pair, latest.current.blocks) : null
    const extension = path.slice(path.lastIndexOf('.')).toLowerCase()
    const language = monaco.languages.getLanguages().find(l => l.extensions?.includes(extension))?.id ?? 'plaintext'
    const model = monaco.editor.createModel(inline?.text ?? pair.after, language)
    const options = {
      theme: 'codelens-light', automaticLayout: true, readOnly: !editing,
      fontFamily: 'Cascadia Mono, Consolas, Microsoft YaHei UI, monospace', fontSize: 14,
      lineHeight: 23, padding: {top: 10, bottom: 16}, lineNumbersMinChars: 4,
      lineDecorationsWidth: 12, scrollBeyondLastLine: false, folding: editing,
      // One decoration source for hover and reference highlights in both layouts.
      occurrencesHighlight: 'off', minimap: {enabled: false}, stickyScroll: {enabled: false}, hover: {enabled: false},
      renderValidationDecorations: editing ? 'on' : 'off',
      renderLineHighlight: editing ? 'all' : 'none',
      scrollbar: {verticalScrollbarSize: 12, horizontalScrollbarSize: 12}
    } satisfies monaco.editor.IStandaloneEditorConstructionOptions

    let timer: number | undefined
    let visible = false
    function hide() {
      window.clearTimeout(timer)
      if (visible) latest.current.onHover(null)
      visible = false
    }
    function bind(view: monaco.editor.ICodeEditor, side: Location['side']) {
      const document = view.getModel()!
      view.onDidChangeCursorPosition(({position}) => {
        const row = inline?.rows[position.lineNumber - 1]
        const line = row ? row.new || row.old : position.lineNumber
        cursor.current = {line, side: row && !row.new ? 'old' : side}
        const block = cursor.current.side === 'old'
          ? row?.block ?? latest.current.blocks.find(b => includesLine(b,line,'old'))
          : undefined
        latest.current.onPosition(block?.newStart ?? line, position.column)
      })
      view.onMouseLeave(hide)
      // Initial layout can change the scroll extents without moving the text.
      view.onDidScrollChange(e=>{if(e.scrollTopChanged||e.scrollLeftChanged)hide()})
      view.onMouseDown(hide)
      view.onKeyDown(hide)
      view.onMouseMove(({target, event}) => {
        window.clearTimeout(timer)
        const type = target.type
        if (event.browserEvent.buttons !== 0 || !(type === mouse.CONTENT_TEXT || type === mouse.CONTENT_EMPTY ||
          type === mouse.GUTTER_LINE_NUMBERS || type === mouse.GUTTER_LINE_DECORATIONS)) return hide()
        if (type !== mouse.CONTENT_TEXT && target.detail.isAfterLines) return hide()
        const position = target.position
        const row = inline?.rows[position.lineNumber - 1]
        const source = row && !row.new ? 'old' : side
        const line = row ? row.new || row.old : position.lineNumber
        const block = row ? row.block : latest.current.blocks.find(b => includesLine(b, line, source) ||
          (editing && !b.newCount && type === mouse.GUTTER_LINE_DECORATIONS &&
            Math.min(b.newStart, document.getLineCount()) === line))
        const word = editing && type === mouse.CONTENT_TEXT ? document.getWordAtPosition(position)?.word ?? '' : ''
        if (!block && !word) return hide()
        const {clientX: x, clientY: y} = event.browserEvent
        timer = window.setTimeout(() => {
          visible = true
          const end = view.getScrolledVisiblePosition({lineNumber:position.lineNumber,column:document.getLineMaxColumn(position.lineNumber)})
          const endX = end ? view.getDomNode()!.getBoundingClientRect().left + end.left : x
          latest.current.onHover({x,y,endX,line,word,side:source,block})
        }, 300)
      })
    }

    let editor: monaco.editor.IEditor
    let original: monaco.editor.ITextModel | undefined
    let oldView: monaco.editor.ICodeEditor | undefined
    let view: monaco.editor.ICodeEditor
    if (split) {
      const diff = monaco.editor.createDiffEditor(root, {
        ...options, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: false,
        originalEditable: false, ignoreTrimWhitespace: false,
        renderMarginRevertIcon: false, renderGutterMenu: false
      })
      original = monaco.editor.createModel(pair.before, language)
      diff.setModel({original, modified: model})
      oldView = diff.getOriginalEditor()
      bind(oldView, 'old')
      view = diff.getModifiedEditor()
      editor = diff
    } else {
      const digits = Math.max(3, String(model.getLineCount()).length)
      const single = monaco.editor.create(root, {
        ...options, model,
        lineNumbersMinChars: inline ? 2 * digits + 4 : 4,
        lineNumbers: inline ? n => {
          const row = inline.rows[n - 1]
          const mark = !row.block ? ' ' : !row.new ? '−' : '+'
          return [row.old, row.new].map(i => String(i || '').padStart(digits, '\u00a0')).join('\u00a0\u00a0') + '\u00a0' + mark
        } : 'on'
      })
      const marks = single.createDecorationsCollection()
      updateMarks.current = () => marks.set(highlights(latest.current.blocks, editing, model.getLineCount()))
      if (editing) {
        single.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => latest.current.onSave())
        single.onDidChangeModelContent(() => {
          hide()
          latest.current.onEdit(model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true))
        })
      }
      editor = view = single
    }
    bind(view, 'new')
    jump.current = ({side, line}) => {
      const target = side === 'old' && oldView ? oldView : view
      let destination = line
      if (inline) {
        const index = inline.rows.findIndex(row => row[side] === line)
        if (index >= 0) destination = index + 1
      } else if (editing && side === 'old') {
        destination = latest.current.blocks.find(b => includesLine(b, line, 'old'))?.newStart ?? line
      }
      const position = target.getModel()!.validatePosition({lineNumber: destination, column: 1})
      target.setPosition(position)
      target.revealLineInCenter(position.lineNumber)
    }
    const focusMarks = view.createDecorationsCollection()
    const oldMarks = oldView?.createDecorationsCollection()
    highlightWord.current = h => {
      focusMarks.clear()
      oldMarks?.clear()
      if (!h) return
      const current = h.side==='old' && oldView ? oldView : view
      const currentModel = current.getModel()!
      const n = inline ? inline.rows.findIndex(row=>row[h.side]===h.line)+1 : h.line
      if(!n || n>currentModel.getLineCount()) return
      const decor:monaco.editor.IModelDeltaDecoration[]=[{
        range:new monaco.Range(n,1,n,1),options:{isWholeLine:true,className:'cl-active-line'}
      }]
      if(h.word){
        const found=currentModel.findMatches(h.word,false,false,true,'~!@#$%^&*()-=+[{]}\\|;:\'",.<>/?',false,200)
        for(const m of found) decor.push({range:m.range,options:{
          inlineClassName:m.range.startLineNumber===n?'cl-hover-token':'cl-same-token'
        }})
      }
      const dest=current===oldView?oldMarks:focusMarks
      dest?.set(decor)
    }
    if (cursor.current) jump.current(cursor.current)
    return () => {
      hide()
      updateMarks.current = null
      highlightWord.current = null
      jump.current = null
      editor.dispose()
      model.dispose()
      original?.dispose()
    }
  }, [path, editing, split, pair.before, pair.after])

  useLayoutEffect(() => {
    updateMarks.current?.()
  }, [blocks, editing, split, path, pair.before, pair.after])
  useLayoutEffect(() => { if (goTo) jump.current?.(goTo) }, [goTo])
  useLayoutEffect(() => { highlightWord.current?.(props.highlight) }, [props.highlight, split])
  return <div className="cl-code-view" ref={host} />
}
