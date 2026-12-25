import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectElision, isPlaceholderLine } from '../src/detect.ts'

const opts = { shrinkRatio: 0.5, minLinesForShrink: 40 }

const placeholders = [
  '// ... existing code ...',
  '  // ...existing code...',
  '// ... rest of the code ...',
  '# ... rest of the file unchanged',
  '/* ... */',
  '// [...]',
  '// ...',
  '# ...',
  '<!-- ... -->',
  '{/* ... existing JSX ... */}',
  '// Rest of the implementation remains the same',
  '// rest of file unchanged',
  '# (other methods unchanged)',
  '// ... other imports',
  '// existing code here',
  '-- ... previous queries ...',
  '// ... (handlers) ...',
  '// code omitted for brevity',
  '// keep the existing implementation',
  '    # Same as before',
  '...',
  '…',
  '// …',
]

const realLines = [
  'const xs = [...a, ...b]',
  'function f(...args) {}',
  '// TODO: handle errors',
  '// Loading...',
  '// This function keeps existing users logged in',
  'console.log("...")',
  'return { ...state, ok: true }',
  '# Wait for the job...',
  '// unchanged values are skipped by the diff algorithm below, which compares each field',
  '* @param rest - the rest of the arguments',
  'print("rest of the code")',
  '',
  '}',
]

for (const line of placeholders) {
  test(`placeholder: ${line}`, () => assert.equal(isPlaceholderLine(line, 'src/app.ts'), true))
}
for (const line of realLines) {
  test(`real code: ${JSON.stringify(line)}`, () => assert.equal(isPlaceholderLine(line, 'src/app.ts'), false))
}

test('bare ... is legal in Python and Markdown', () => {
  assert.equal(isPlaceholderLine('...', 'stubs/api.pyi'), false)
  assert.equal(isPlaceholderLine('...', 'README.md'), false)
  assert.equal(isPlaceholderLine('# ... rest unchanged', 'app.py'), true)
})

test('edit introducing a placeholder is flagged with its line number', () => {
  const finding = detectElision('function a() {\n  // ... existing code ...\n  return 2\n}', 'function a() {\n  setup()\n  return 1\n}', false, opts)
  assert.deepEqual(finding, { kind: 'placeholder', hits: [{ line: 2, text: '// ... existing code ...' }] })
})

test('placeholders already present in the original are not flagged', () => {
  const old = 'a\n// ...\nb'
  assert.equal(detectElision('a\n// ...\nc', old, false, opts), undefined)
  assert.equal(detectElision('a\n// ...\n// ...\nc', old, false, opts)?.kind, 'placeholder')
})

test('whole-file shrink below the ratio is flagged; new files are not', () => {
  const big = Array.from({ length: 100 }, (_, i) => `line ${i}`).join('\n')
  assert.deepEqual(detectElision('line 0\nline 1', big, true, opts), { kind: 'shrink', oldLines: 100, newLines: 2 })
  assert.equal(detectElision(big.slice(0, big.length / 2 + 200), big, true, opts), undefined)
  assert.equal(detectElision('tiny', undefined, true, opts), undefined)
  assert.equal(detectElision('tiny', big, false, opts), undefined)
  assert.equal(detectElision('tiny', big, true, { ...opts, shrinkRatio: 0 }), undefined)
})

test('extra patterns extend detection', () => {
  assert.equal(detectElision('x\nSNIP\ny', '', false, { ...opts, extraPatterns: ['^SNIP$'] })?.kind, 'placeholder')
})

test('ordinary comments that mention "unchanged" or "the rest" are not placeholders', () => {
  for (const line of ['// unchanged since v1 for compatibility', '// Keep the rest of the list sorted', '  // ...and then we retry', '// The rest of the request is validated by zod']) {
    assert.equal(isPlaceholderLine(line, 'a.ts'), false, line)
  }
  assert.equal(isPlaceholderLine('    """..."""', 'a.py'), false)
  for (const line of ['-- rest of the query unchanged', '/* rest of styles unchanged */', '// keep the rest as is', '// ... (unchanged)']) {
    assert.equal(isPlaceholderLine(line, 'a.ts'), true, line)
  }
})

test('a comment that describes code the edit keeps is not a placeholder', () => {
  const edit = (next: string, old: string, more = {}) => detectElision(next, old, false, { ...opts, path: 'a.ts', ...more })?.kind
  for (const comment of ['// original content as-is', '# same as before', '/* existing implementation */', '// value remains unchanged']) {
    assert.equal(edit(`${comment}\nreturn originalContent`, 'return originalContent'), undefined, comment)
    assert.equal(edit(`return originalContent\n\n  ${comment}`, 'return originalContent'), undefined, comment)
    // The edit may start in the middle of an indented line.
    assert.equal(edit(`${comment}\n    return originalContent`, 'return originalContent'), undefined, comment)
  }
  // Re-indenting and adding code around it keeps the old lines too.
  assert.equal(edit('if (!changed) {\r\n  // original content as-is\r\n  return originalContent\r\n}', 'return originalContent'), undefined)
  assert.equal(detectElision('a()\n// existing logic\nb()\nc()\n', 'a()\nb()\n', true, opts), undefined)
})

test('the same comment is still a placeholder when code is lost or missing', () => {
  const edit = (next: string, old: string, more = {}) => detectElision(next, old, false, { ...opts, path: 'a.ts', ...more })?.kind
  // It replaces the code.
  assert.equal(edit('// original content as-is', 'return originalContent'), 'placeholder')
  assert.equal(edit('// original content as-is\nreturn b', 'const a = 1\nreturn b'), 'placeholder')
  // A line is dropped elsewhere, changed, or only kept once out of twice.
  assert.equal(edit('// existing logic\na()\nb()', 'a()\nb()\nc()'), 'placeholder')
  assert.equal(edit('// existing logic\nsave(user)', 'save(user, options)'), 'placeholder')
  assert.equal(edit('// existing logic\na()', 'a()\na()'), 'placeholder')
  assert.equal(edit('// existing logic\nb()\na()', 'a()\nb()'), 'placeholder')
  // Nothing is lost, but new code is left out.
  assert.equal(edit('function a() {\n  run()\n}\nfunction b() {\n  // same as before\n}', 'function a() {\n  run()\n}'), 'placeholder')
  // Every old line survives, but the comment is all there is of a body.
  const load = '  const res = get(id)\n  return res\n}'
  assert.equal(edit(`function load(id) {\n  // same as before\n}\n\nasync function loadAsync(id) {\n${load}`, `function load(id) {\n${load}`), 'placeholder')
  for (const [stub, old] of [
    ["  } else if (kind === 'b') {\n    // same as above\n", '  } else {\n    reject()\n  }'],
    ["    case 'b':\n      // same as above\n", "    case 'c':\n      run()"],
    ['def update(self, id):\n    # same as before\n\n', 'def delete(self, id):'],
    ["    elif kind == 'b':\n        # same as above\n", '    else:\n        reject()'],
    ['  lint:\n    # same as above\n\n', '  deploy:\n    runs-on: x'],
  ]) {
    assert.equal(edit(stub + old, old!), 'placeholder', stub)
    assert.equal(detectElision(stub + old, old, true, opts)?.kind, 'placeholder', stub)
  }
  assert.equal(edit('  end\n\n  def update\n    # same as above\n  end\nend', '  end\nend'), 'placeholder')
  assert.equal(edit('def load(id)\n    # same as before\n  end\n  def other(id)\n    get(id)', 'def load(id)\n    get(id)'), 'placeholder')
  assert.equal(edit('    </div>\n    <div>\n      {/* same as above */}\n    </div>\n  </div>', '    </div>\n  </div>'), 'placeholder')
  assert.equal(edit('// original content as-is', ''), 'placeholder')
  assert.equal(detectElision('// original content as-is\nreturn a', undefined, true, opts)?.kind, 'placeholder')
  // Wording that announces missing code, and the user's own patterns, always count.
  for (const comment of ['// ... existing code ...', '// existing code here', '// rest of the file unchanged', '// code omitted for brevity', '// remaining functions unchanged', '// ...']) {
    assert.equal(edit(`${comment}\nreturn a`, 'return a'), 'placeholder', comment)
  }
  assert.equal(edit('// original content as-is\nreturn a', 'return a', { extraPatterns: ['as-is'] }), 'placeholder')
})

test('detectElision skips invalid extraPatterns instead of throwing', () => {
  assert.equal(detectElision('x\nSNIP\ny', '', false, { ...opts, extraPatterns: ['[unclosed', '^SNIP$'] })?.kind, 'placeholder')
  assert.equal(detectElision('const a = 1', '', false, { ...opts, extraPatterns: ['[unclosed'] }), undefined)
})
