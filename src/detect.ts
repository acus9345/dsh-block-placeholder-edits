/**
 * Detection of lazy elisions in file edits.
 *
 * Models sometimes "rewrite" a file by emitting only the changed part and a
 * placeholder comment such as `// ... existing code ...`. Written to disk,
 * that placeholder silently deletes the code it stands for. This module
 * finds such placeholders in new text that were not already present in the
 * text being replaced, and flags whole-file rewrites that drop most of a
 * file.
 */

/** One placeholder line found in the new text. */
export interface ElisionHit {
  /** 1-based line number inside the new text. */
  line: number
  /** The placeholder line, trimmed. */
  text: string
}

/** Result of analysing one mutation. */
export type ElisionFinding =
  | { kind: 'placeholder'; hits: ElisionHit[] }
  | { kind: 'shrink'; oldLines: number; newLines: number }

/** Analysis options. */
export interface DetectOptions {
  /** Flag a whole-file rewrite whose line count falls below this fraction of the original. 0 disables. */
  shrinkRatio: number
  /** Only apply the shrink rule to originals with at least this many lines. */
  minLinesForShrink: number
  /** Extra regular expressions (source strings) that mark a placeholder line. */
  extraPatterns?: readonly string[]
  /** File path, used to relax rules for languages where `...` is valid code. */
  path?: string
}

const COMMENT_START = /^(?:\/\/+|#+|\/\*+|\*|<!--|--|;+|%+|\{\s*\/\*|REM\b|"""|''')\s*/i
const COMMENT_END = /\s*(?:\*+\/\s*\}?|-->|"""|''')\s*$/

const DOTS = /(?:\.\s*){3,}|…/
const ELISION_WORDS = new RegExp([
  String.raw`\brest of (?:the )?(?:code|file|implementation|function|class|component|module|methods?|logic|content|body|tests?|file contents?|query|styles?|template|markup|config(?:uration)?)\b`,
  String.raw`\b(?:remains?|stays?|is|are|kept|left) (?:the same|unchanged|as[- ]is|as before)\b`,
  String.raw`\bunchanged\b`,
  String.raw`\b(?:existing|previous|original|prior|other|remaining|same) (?:code|implementation|logic|methods?|functions?|imports?|content|lines|props|properties|fields|routes|handlers|tests?|cases|styles|config(?:uration)?|exports|definitions?)\b`,
  String.raw`\b(?:code|content|implementation|details?|lines?) (?:omitted|elided|truncated|skipped|removed for brevity)\b`,
  String.raw`\b(?:omitted|elided|truncated) for brevity\b`,
  String.raw`\bfor brevity\b`,
  String.raw`\bsame as (?:before|above|original|existing)\b`,
  String.raw`\bkeep (?:the )?(?:existing|original|rest)\b`,
  String.raw`\b(?:your|the) (?:existing|original) (?:code|implementation)\b`,
  String.raw`\b(?:insert|add|put) (?:the )?(?:rest|remaining|existing)\b`,
  String.raw`\betc\.?$`,
].join('|'), 'i')

/** Languages where a bare `...` line is legal code (Python Ellipsis, Go variadics are inline). */
const BARE_DOTS_OK = /\.(?:py|pyi|pyx|md|mdx|markdown|txt|rst|adoc|org|tex|csv|json|ya?ml|toml|ini|log|svg|html?)$/i

/**
 * Test whether one line is an elision placeholder.
 * @param raw - the line.
 * @param path - optional path for language rules.
 * @param extra - compiled extra patterns.
 * @returns true when the line stands in for omitted code.
 */
export function isPlaceholderLine(raw: string, path: string | undefined, extra: readonly RegExp[] = []): boolean {
  const line = raw.trim()
  if (line.length === 0 || line.length > 160) return false
  if (extra.some(re => re.test(line))) return true
  const bare = line.replace(/[,;]$/, '')
  if (/^(?:\.\.\.|…)$/.test(bare) || /^\[?(?:\.\.\.|…)\]?$/.test(bare) || /^\{\s*(?:\.\.\.|…)\s*\}$/.test(bare) || /^\((?:\.\.\.|…)\)$/.test(bare)) {
    return path === undefined || !BARE_DOTS_OK.test(path)
  }
  const comment = COMMENT_START.exec(line)
  if (comment === null) return false
  const body = line.slice(comment[0].length).replace(COMMENT_END, '').trim()
  if (body.length === 0) return false
  // A `"""..."""` docstring is a stub, not elided code.
  if (/^\[?(?:\.\s*){3,}\]?$|^…$/.test(body)) return !/^(?:"""|''')/.test(comment[0])
  if (/^(?:TODO|FIXME|XXX|NOTE)\b/i.test(body) && !ELISION_WORDS.test(body)) return false
  const hasDots = DOTS.test(body)
  const hasWords = ELISION_WORDS.test(body)
  if (hasDots && hasWords) return true
  // Without an ellipsis, require the strong phrasings that only appear in placeholders.
  // `unchanged` and `keep the rest` also show up in real comments ("unchanged since v1", "keep the rest sorted"),
  // so they only count at the end of the comment.
  if (hasWords && /\b(?:rest of (?:the )?(?:code|file|implementation|function|class|component|module|methods?|logic|content|body|tests?|query|styles?|template|markup|config)|remains?|omitted|for brevity|same as|(?:existing|previous|original|remaining) (?:code|implementation|logic|methods|functions|content))\b|\bunchanged\W*$|\bkeep (?:the )?(?:existing|original|rest)(?: (?:code|implementation|as[- ]is|unchanged|the same))?\W*$/i.test(body)) {
    return body.split(/\s+/).length <= 12
  }
  // `// ... handlers ...` style: dots wrapping a short noun phrase.
  if (/^(?:\.\s*){3,}[\w\s/()-]{1,40}(?:\.\s*){3,}$|^(?:\.\s*){2,}\.\s+\(?[\w\s-]{1,30}\)?$/.test(body)) return true
  return false
}

/**
 * Collect placeholder lines in `text`.
 * @param text - new text.
 * @param path - optional path for language rules.
 * @param extra - compiled extra patterns.
 * @returns hits in line order.
 */
export function findPlaceholders(text: string, path?: string, extra: readonly RegExp[] = []): ElisionHit[] {
  const hits: ElisionHit[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    if (isPlaceholderLine(lines[i]!, path, extra)) hits.push({ line: i + 1, text: lines[i]!.trim() })
  }
  return hits
}

/** Phrases that say code is missing or goes here, rather than describing the code next to them. */
const STAND_IN = /\b(?:rest of|omitted|elided|truncated|skipped|removed|brevity|here|goes?|insert|add|put|remaining|other|etc)\b/i

/** A line that starts a block, so a comment under it may stand for the block's body. */
const OPENS_BLOCK = /[{([:]$|^(?:def|class|module|if|unless|else|elsif|while|until|for|begin)\b|\b(?:do|then)$/

/**
 * Find comments that only describe code the edit keeps, such as `// original content as-is` above an
 * untouched `return originalContent`. That needs an edit that removes no line of the old text, and a
 * comment right next to a kept line at the same indentation, with no ellipsis and no wording that
 * announces missing code. Without the indentation, the comment could be the whole body of a block.
 * @param newText - text being written.
 * @param previous - text being replaced.
 * @returns a test for a hit in `newText`.
 */
function harmlessComment(newText: string, previous: string): (hit: ElisionHit) => boolean {
  const raw = newText.split(/\r?\n/)
  const lines = raw.map(line => line.trim())
  const kept = new Set<number>()
  let at = 0
  for (const line of previous.split(/\r?\n/)) {
    const old = line.trim()
    if (old.length === 0) continue
    at = lines.indexOf(old, at)
    if (at === -1) return () => false
    // A lone `}` or `*/` matches almost anywhere, so it says nothing about what the comment refers to.
    if (/\w/.test(old)) kept.add(at)
    at += 1
  }
  const neighbour = (from: number, step: 1 | -1): number => {
    let i = from + step
    while (lines[i] === '') i += step
    return i
  }
  const indent = (i: number): number => raw[i]!.length - raw[i]!.trimStart().length
  // The first line's indentation is unknown, because an edit may start in the middle of a line.
  const describes = (comment: number, i: number): boolean => kept.has(i)
    && (indent(i) === indent(comment) || comment === 0 || (i === 0 && !OPENS_BLOCK.test(lines[0]!)))
  return (hit) => {
    const comment = hit.line - 1
    return !DOTS.test(hit.text) && !STAND_IN.test(hit.text)
      && (describes(comment, neighbour(comment, 1)) || describes(comment, neighbour(comment, -1)))
  }
}

const countLines = (text: string): number => (text.length === 0 ? 0 : text.replace(/\r?\n$/, '').split(/\r?\n/).length)

/**
 * Analyse one mutation.
 * @param newText - text being written (whole file or replacement span).
 * @param previous - text being replaced: the file for writes, `old_string` for edits; undefined for a new file.
 * @param wholeFile - the mutation replaces the entire file.
 * @param options - thresholds and extra patterns.
 * @returns the finding, or undefined when the edit looks complete.
 */
export function detectElision(
  newText: string,
  previous: string | undefined,
  wholeFile: boolean,
  options: DetectOptions,
): ElisionFinding | undefined {
  const extra: RegExp[] = []
  for (const p of options.extraPatterns ?? []) {
    try {
      extra.push(new RegExp(p, 'i'))
    } catch {
      // Skip invalid regexes so a malformed pattern cannot crash detection.
    }
  }
  const hits = findPlaceholders(newText, options.path, extra)
  if (hits.length > 0) {
    // A placeholder that already existed the same number of times is not new.
    const before = new Map<string, number>()
    for (const hit of findPlaceholders(previous ?? '', options.path, extra)) before.set(hit.text, (before.get(hit.text) ?? 0) + 1)
    const fresh = hits.filter((hit) => {
      const n = before.get(hit.text) ?? 0
      if (n > 0) {
        before.set(hit.text, n - 1)
        return false
      }
      return true
    })
    const harmless = harmlessComment(newText, previous ?? '')
    const blocked = fresh.filter(hit => extra.some(re => re.test(hit.text)) || !harmless(hit))
    if (blocked.length > 0) return { kind: 'placeholder', hits: blocked }
  }
  if (wholeFile && previous !== undefined && options.shrinkRatio > 0) {
    const oldLines = countLines(previous)
    const newLines = countLines(newText)
    if (oldLines >= options.minLinesForShrink && newLines < oldLines * options.shrinkRatio) {
      return { kind: 'shrink', oldLines, newLines }
    }
  }
  return undefined
}
