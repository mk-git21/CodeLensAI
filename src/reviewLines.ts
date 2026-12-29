import type { Block, Pair } from '../electron/types'

// A deletion has no current line, and an addition has no original line.
// Keep them as real display rows so both sides support selection and hover.
export function reviewLines(pair: Pair, blocks: Block[]) {
  const original = pair.before.split(/\r\n?|\n/)
  const current = pair.after.split(/\r\n?|\n/)
  const rows: { old: number; new: number; block?: Block }[] = []
  const lines: string[] = []
  let oldLine = 1
  let newLine = 1

  function unchanged() {
    lines.push(current[newLine - 1])
    rows.push({old: oldLine <= original.length ? oldLine++ : 0, new: newLine++})
  }

  for (const block of blocks) {
    while (newLine < block.newStart) unchanged()
    for (let i = 0; i < block.oldCount; i++) {
      lines.push(original[oldLine - 1])
      rows.push({old: oldLine++, new: 0, block})
    }
    for (let i = 0; i < block.newCount; i++) {
      lines.push(current[newLine - 1])
      rows.push({old: 0, new: newLine++, block})
    }
  }
  if (pair.after || !rows.length) {
    while (newLine <= current.length) unchanged()
  }
  return { text: lines.join('\n'), rows }
}
