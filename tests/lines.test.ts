import test from 'node:test'
import assert from 'node:assert/strict'
import { getBlocks } from '../src/changes'
import { reviewLines } from '../src/reviewLines'

test('连续替换共用一个悬停块，后续变更按各自的源行号定位', () => {
  const pair = {before: '开头\r\n旧甲\r\n旧乙\r\n保持\r\n旧丙', after: '开头\n新甲\n保持\n新乙\n新丙'}
  const blocks = getBlocks(pair)
  assert.deepEqual(blocks, [
    {oldStart: 2, oldCount: 2, newStart: 2, newCount: 1, before: '旧甲\n旧乙\n', after: '新甲\n'},
    {oldStart: 5, oldCount: 1, newStart: 4, newCount: 2, before: '旧丙', after: '新乙\n新丙'}
  ])
  const {text, rows} = reviewLines(pair, blocks)
  assert.equal(text, '开头\n旧甲\n旧乙\n新甲\n保持\n旧丙\n新乙\n新丙')
  assert.deepEqual(rows.map(row => [row.old, row.new, row.block ? blocks.indexOf(row.block) : -1]), [
    [1, 1, -1], [2, 0, 0], [3, 0, 0], [0, 2, 0],
    [4, 3, -1], [5, 0, 1], [0, 4, 1], [0, 5, 1]
  ])
})

test('纯新增、纯删除的空侧使用下一行号，整文件删除不产生空白悬停行', () => {
  const pair = {before: 'a\nb\n末尾\n', after: '开头\na\nb\n'}
  assert.deepEqual(getBlocks(pair), [
    {oldStart: 1, oldCount: 0, newStart: 1, newCount: 1, before: '', after: '开头\n'},
    {oldStart: 3, oldCount: 1, newStart: 4, newCount: 0, before: '末尾\n', after: ''}
  ])
  const deleted = {before: 'a\nb\n', after: ''}
  assert.equal(reviewLines(deleted, getBlocks(deleted)).text, 'a\nb')
  assert.deepEqual(getBlocks({before: 'a\r\n', after: 'a\n'}), [])
})

test('空行、尾换行、中文、CRLF 组合中每个可悬停行都匹配原文和所属块', () => {
  const samples = ['', 'a', 'a\n', '\n', '\n\n', 'a\nb', 'a\nb\n', 'a\r\nb\r\n', 'a\nb\nc',
    'a\nc\nx\n', 'a\nb\nc\n', 'a\nb\nc\nd\ne', 'a\nb\nc\nx\nf', '行\n内容\n', 'a\n\nx\nb\n']
  for (const before of samples) for (const after of samples) {
    const pair = {before, after}
    const blocks = getBlocks(pair)
    const {text, rows} = reviewLines(pair, blocks)
    const shown = text.split('\n')
    assert.equal(shown.length, rows.length)
    for (const side of ['old', 'new'] as const) {
      const lines = (side === 'old' ? before : after).split(/\r?\n/)
      rows.forEach((row, index) => {
        if (row[side]) assert.equal(shown[index], lines[row[side] - 1])
      })
      for (const block of blocks) {
        const start = side === 'old' ? block.oldStart : block.newStart
        const count = side === 'old' ? block.oldCount : block.newCount
        const numbers = rows.filter(row => row.block === block && row[side]).map(row => row[side])
        assert.deepEqual(numbers, Array.from({length: count}, (_, i) => start + i))
      }
    }
  }
})
