/**
 * Client half of dsh-sticky-question.
 *
 * What the chat DOM actually looks like (DeepSeek Harness 2.x client, verified
 * against the shipped sources inside app.asar):
 *
 *   <div class="scroll">                     the only overflow ancestor
 *     └── <div class="column" data-chat-flow>
 *           └── <div class="flowItem" data-chat-flow-key="…">   one row per node
 *                 └── <div class="userRow">                     user message row
 *                       ├── slot chain (conversation.chat.user.before)
 *                       ├── <div class="userStack">             question content
 *                       │     ├── [data-message-attachments]
 *                       │     ├── [data-message-bubble]
 *                       │     └── .referenceSummary
 *                       └── actions (copy / edit …)
 *
 * The generation progress is NOT inside the question row: ChatFlow renders
 * `RunningStatus` as its own row (`div[data-chat-running]`) after the flow
 * entries, and a turn-process step is its own `data-chat-flow-kind` row. So a
 * question can be folded without ever touching the progress indicator.
 *
 * 0.5.0 changes the folding mechanism completely:
 *  - the row itself is pinned (0.4.0 walked up to the scroll container's child
 *    and therefore clamped the whole `data-chat-flow` column);
 *  - the row never gets `overflow` / `max-height` — only the question content
 *    node (`userStack`) is hidden and a plugin-owned summary strip is shown in
 *    its place, so attachments, screenshots and pasted walls of text cost a
 *    stable 2 lines instead of the viewport, and nothing else in the row can be
 *    clipped by accident;
 *  - the strip is a fixed-height element of our own, so its height cannot
 *    depend on the text length or on an image loading late.
 *
 * Everything the plugin adds is tagged with `data-dsq-*` so it can be stripped
 * again deterministically, and all observers/listeners/timers are released by
 * `ctx.effect`'s disposer.
 */
window.__ModuleLoader__.load({
  id: 'dsh-sticky-question',
  factory() {
    const VERSION = '0.5.0'
    const CHANNEL = '/sticky-question'
    const STYLE_ID = 'dsh-sticky-question-style'
    /** Marks the pinned row. Set on the row itself — never on an ancestor. */
    const ATTR = 'data-dsh-pinned-q'
    /** Marks the question content node while it is folded away. */
    const HIDE_ATTR = 'data-dsq-folded'
    /** Our own summary strip (a stand-in for the folded content). */
    const SUMMARY_ATTR = 'data-dsq-summary'
    const BAR_ATTR = 'data-dsq-bar'
    /** Set on the row while its un-folded (expanded / "全文") content is capped. */
    const CAPPED_ATTR = 'data-dsq-capped'
    const ROW = '[data-chat-flow-key]'
    const BUBBLE = '[data-message-bubble]'
    const ATTACH = '[data-message-attachments]'
    const RUNNING = '[data-chat-running]'
    const DIAG_ATTR = 'data-dsh-sticky-question'
    /** Do not flood the log: at most one report per interval unless the state changes. */
    const REPORT_INTERVAL_MS = 1500
    /** Persisted number of visible lines; 0 means "never collapse". */
    const LINES_KEY = 'dsh-sticky-question.lines'
    const LINE_CHOICES = [1, 2, 3, 5, 8, 0]
    /** Hard ceiling for the expanded ("全文") view: it must never cover the answer. */
    const EXPANDED_MAX_PX = 480
    const EXPANDED_MAX_VH = 0.55
    const DEFAULT_LINES = 1
    /** Streaming re-renders fire the observer dozens of times a second. */
    const MIN_INTERVAL_MS = 120
    /** Below this viewport height the strip drops to a single line. */
    const SHORT_VIEWPORT_PX = 620
    /** Upper bound for the summary text we keep in memory. */
    const SUMMARY_CHARS = 400

    const CSS = `
[${ATTR}] {
  position: sticky !important;
  top: 0 !important;
  z-index: 8;
  isolation: isolate;
  /* A visibly different plane from the answer below: tinted surface, accent
     edge and a hairline bottom border, so "this is your question, pinned"
     reads at a glance instead of looking like part of the reply. */
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, light-dark(#4176e6, #7aaaff)) 11%, var(--dsw-alias-bg-page, light-dark(#ffffff, #171717)));
  box-shadow:
    inset 3px 0 0 0 color-mix(in srgb, var(--dsw-alias-state-business-primary, light-dark(#4176e6, #7aaaff)) 78%, transparent),
    0 10px 14px -12px rgba(0, 0, 0, 0.55);
  border-bottom: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  border-radius: 0 0 12px 12px;
  padding-left: 6px;
}

/* The summary strip is ours: fixed height, independent of the real content. */
[${SUMMARY_ATTR}] {
  display: block;
  margin: 6px 12px 2px;
  /* Inherit the host chat font size so the strip matches the message text. */
  font-size: inherit;
  line-height: 1.5;
  font-family: inherit;
  color: var(--dsw-alias-label-primary, light-dark(#0f1115, #f9fafb));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* Only the text is clamped; the attachment chip sits outside the clamp so
   "附件 N" can never be clipped away by a long question. */
[${SUMMARY_ATTR}] [data-dsq-text] {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: var(--dsq-lines, 2);
  max-height: calc(var(--dsq-lines, 2) * 1.5em);
  overflow: hidden;
}
[${SUMMARY_ATTR}] [data-dsq-attach] {
  display: inline-block;
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, light-dark(#4b4f56, #adb2b8));
  border: .5px solid color-mix(in srgb, currentColor 30%, transparent);
  vertical-align: 1px;
}
[${SUMMARY_ATTR}][hidden],
[${ATTR}] [${HIDE_ATTR}] {
  display: none !important;
}

/* Expanded / "全文": the content is fully visible but bounded, and scrolls
   inside the pinned block. Without this a long question or a pasted screenshot
   pushes the answer (and the task progress) out of the viewport. */
[${ATTR}][${CAPPED_ATTR}] {
  max-height: var(--dsq-cap, 55vh);
  overflow-y: auto;
  overscroll-behavior: contain;
}

[${BAR_ATTR}] {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  height: 16px;
  margin: 0 10px 4px;
  /* Follow the host's own type scale (changing the DSH font size resizes this
     strip too); only line-height is pinned so the bar stays one row. */
  font-size: var(--dsw-font-size-sm, 0.875em);
  line-height: 1.2;
  font-family: inherit;
  color: var(--dsw-alias-label-secondary, light-dark(#4b4f56, #adb2b8));
  user-select: none;
  opacity: .55;
  transition: opacity .12s ease;
}
[${ATTR}]:hover [${BAR_ATTR}],
[${BAR_ATTR}]:focus-within {
  opacity: 1;
}
[${BAR_ATTR}] button {
  appearance: none;
  cursor: pointer;
  padding: 0 6px;
  height: 16px;
  font: inherit;
  color: inherit;
  line-height: 1;
  background: color-mix(in srgb, var(--dsw-alias-bg-page, light-dark(#ffffff, #171717)) 82%, transparent);
  border: .5px solid color-mix(in srgb, currentColor 22%, transparent);
  border-radius: 999px;
}
[${BAR_ATTR}] button:hover {
  color: var(--dsw-alias-label-primary, light-dark(#0f1115, #f9fafb));
  border-color: color-mix(in srgb, currentColor 42%, transparent);
}
[${BAR_ATTR}] button:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, light-dark(#4176e6, #7aaaff));
  outline-offset: 1px;
}
[${BAR_ATTR}] [hidden] {
  display: none !important;
}
`

    /* ------------------------------- state ------------------------------- */

    function readLines() {
      try {
        const stored = window.localStorage?.getItem(LINES_KEY)
        if (stored !== null && stored !== undefined && stored !== '') {
          const value = Number(stored)
          if (LINE_CHOICES.includes(value)) return value
        }
      } catch {
        // Private mode / disabled storage: fall back to the default.
      }
      return DEFAULT_LINES
    }

    function writeLines(value) {
      try {
        window.localStorage?.setItem(LINES_KEY, String(value))
      } catch {
        // Persisting is a nicety, never a failure.
      }
    }

    const state = {
      /** Preferred number of summary lines (0 = never fold). */
      lines: readLines(),
      /** flow-keys the user explicitly expanded; reset on reload. */
      expanded: new Set(),
      /** Per-key measurement cache: text does not change while it streams. */
      measures: new Map(),
      /** Cached last decision; only a change invalidates it. */
      decision: null,
      /** Force a fresh measurement on the next run. */
      force: true,
    }

    /** Viewport height can shrink under us; folding must stay useful then. */
    function effectiveLines() {
      if (state.lines === 0) return 0
      try {
        if (window.innerHeight > 0 && window.innerHeight < SHORT_VIEWPORT_PX) return 1
      } catch {
        // No window: keep the stored value.
      }
      return state.lines
    }

    /* ----------------------------- dom helpers --------------------------- */

    function ensureStyle() {
      if (document.getElementById(STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = CSS
      document.head.appendChild(style)
    }

    function hasBubble(node) {
      if (node.matches(BUBBLE)) return true
      return node.querySelector(BUBBLE) !== null
    }

    /** The nearest ancestor that actually scrolls — sticky is relative to it. */
    function scrollerOf(element) {
      let node = element.parentElement
      while (node !== null && node !== document.body && node !== document.documentElement) {
        const style = window.getComputedStyle(node)
        if (style.overflowY === 'auto' || style.overflowY === 'scroll') return node
        node = node.parentElement
      }
      return element.parentElement
    }

    /**
     * An ancestor with `overflow: hidden/clip` between the row and the scroller
     * defeats `position: sticky` silently. Detect it so the log tells the truth
     * instead of claiming a pin that does not stick.
     */
    function stickyBlocker(row, container) {
      let node = row.parentElement
      while (node !== null && node !== container && node !== document.body) {
        const style = window.getComputedStyle(node)
        if (style.overflowY !== 'visible' || style.overflowX !== 'visible') return node
        node = node.parentElement
      }
      return null
    }

    /**
     * The nodes that make up the question's visible content. We hide these one
     * by one instead of hiding their wrapper: the wrapper (`userStack`) also
     * carries the plugin-visible structure, and on a future client version the
     * row may hold a progress/status node that must never be folded away.
     */
    function contentNodesOf(row) {
      // `referenceSummary` is the "引用/引文" block that sits next to the
      // bubble; it can be several lines tall, so it has to fold with the rest.
      // The class is the component's own name (not a build hash) in this client.
      return Array.from(
        row.querySelectorAll(`${BUBBLE}, ${ATTACH}, [class*="referenceSummary"]`),
      ).filter((node) => !node.closest(`[${BAR_ATTR}],[${SUMMARY_ATTR}]`))
    }

    /**
     * Cheap change detector for the measurement cache. Streaming text, a late
     * image or a reference block all change this signature, so a reused row can
     * never keep a stale height.
     */
    function contentSignatureOf(nodes) {
      let chars = 0
      let attachments = 0
      let pixels = 0
      for (const node of nodes) {
        chars += (node.textContent ?? '').length
        if (node.matches(ATTACH)) attachments += node.children.length > 0 ? node.children.length : 1
        // A late-loading image keeps text and child count identical but changes
        // the box; fold the natural size into the signature so the cached
        // measurement cannot survive a freshly decoded screenshot.
        for (const img of node.querySelectorAll('img')) {
          pixels += (img.naturalWidth || 0) + (img.naturalHeight || 0)
        }
      }
      return `${nodes.length}:${chars}:${attachments}:${pixels}`
    }

    function summaryTextOf(row) {
      const bubble = row.querySelector(BUBBLE)
      // `textContent`, not `innerText`: the bubble is hidden while folded and
      // `innerText` of a display:none element is empty in some engines.
      const text = (bubble?.textContent ?? '').replace(/\s+/g, ' ').trim()
      return text.length > SUMMARY_CHARS ? `${text.slice(0, SUMMARY_CHARS)}…` : text
    }

    function attachmentCountOf(row) {
      // An attachment row may hold several items or (on some versions) be the
      // single attachment node itself; count items when present, else 1 each.
      let count = 0
      for (const group of row.querySelectorAll(ATTACH)) {
        count += group.children.length > 0 ? group.children.length : 1
      }
      return count
    }

    function lineHeightOf(row) {
      const probe = row.querySelector(BUBBLE) ?? row
      const style = window.getComputedStyle(probe)
      const declared = Number.parseFloat(style.lineHeight)
      if (Number.isFinite(declared) && declared > 0) return declared
      const fontSize = Number.parseFloat(style.fontSize)
      return Number.isFinite(fontSize) && fontSize > 0 ? fontSize * 1.6 : 24
    }

    /** Report the decision both to the DOM (cheap, for the user) and to the host log. */
    function makeReporter(rpc) {
      let last = ''
      let lastAt = 0

      const call = (endpoint, payload) => {
        if (rpc === undefined || rpc === null) return
        try {
          Promise.resolve(rpc.call(CHANNEL, endpoint, payload ?? {})).catch(() => {})
        } catch {
          // A broken log channel must never break pinning.
        }
      }

      return {
        report(detail, extra = {}) {
          const signature = `${detail.state}|${detail.folded}|${detail.lines}|${detail.expanded}`
          document.documentElement.setAttribute(DIAG_ATTR, detail.state)
          const now = Date.now()
          if (signature === last && now - lastAt < REPORT_INTERVAL_MS) return
          last = signature
          lastAt = now
          call('log', { event: 'repin', version: VERSION, ...detail, ...extra })
        },
        event(event, extra = {}) {
          call('log', { event, version: VERSION, ...extra })
        },
      }
    }

    /* ------------------------------ collapsing --------------------------- */

    /** Build (once per row+key) the toolbar: a single [展开/收起] button. */
    function ensureBar(row, key, rerun) {
      let bar = row.querySelector(`:scope > [${BAR_ATTR}]`)
      if (bar instanceof HTMLElement && bar.dataset.dsqKey === key) return bar
      if (bar instanceof HTMLElement) bar.remove()

      bar = document.createElement('div')
      bar.setAttribute(BAR_ATTR, '')
      bar.dataset.dsqKey = key
      // Just one control: the number of lines is a fixed default now, so a
      // chooser would be a button that does nothing.
      bar.innerHTML = '<button type="button" data-dsq-toggle aria-expanded="false">展开</button>'

      const toggle = bar.querySelector('[data-dsq-toggle]')
      // Never `preventDefault()` here: it would swallow focus on the button.
      // Stopping propagation keeps the chat surface from starting a
      // selection/drag underneath.
      bar.addEventListener('pointerdown', (event) => event.stopPropagation())
      bar.addEventListener('click', (event) => event.stopPropagation())

      if (toggle instanceof HTMLElement) {
        toggle.addEventListener('click', () => {
          if (state.expanded.has(key)) state.expanded.delete(key)
          else state.expanded.add(key)
          state.force = true
          rerun()
        })
      }

      row.appendChild(bar)
      return bar
    }

    /** Build (once per row+key) the summary strip that stands in for the content. */
    function ensureSummary(row, key, rerun) {
      let summary = row.querySelector(`:scope > [${SUMMARY_ATTR}]`)
      if (summary instanceof HTMLElement && summary.dataset.dsqKey === key) return summary
      if (summary instanceof HTMLElement) summary.remove()

      summary = document.createElement('div')
      summary.setAttribute(SUMMARY_ATTR, '')
      summary.dataset.dsqKey = key
      summary.setAttribute('dir', 'auto')
      // Keep the toolbar reachable: a summary strip whose own text is
      // selectable would otherwise swallow the first pointer drag.
      summary.addEventListener('pointerdown', (event) => event.stopPropagation())

      row.insertBefore(summary, row.firstChild)
      return summary
    }

    function fillSummary(summary, row) {
      const text = summaryTextOf(row)
      const attachments = attachmentCountOf(row)
      summary.replaceChildren()
      const body = document.createElement('span')
      body.setAttribute('data-dsq-text', '')
      body.textContent = text
      summary.appendChild(body)
      if (attachments > 0) {
        const chip = document.createElement('span')
        chip.setAttribute('data-dsq-attach', '')
        chip.textContent = `附件 ${attachments}`
        summary.appendChild(chip)
      }
    }

    /** Measure the real content height once per key (folded nodes are hidden). */
    function measure(row, nodes, key) {
      const signature = contentSignatureOf(nodes)
      const cached = state.measures.get(key)
      if (cached !== undefined && cached.signature === signature && !state.force) return cached
      const hidden = nodes.filter((node) => node.hasAttribute(HIDE_ATTR))
      for (const node of hidden) node.removeAttribute(HIDE_ATTR)
      let contentHeight = 0
      for (const node of nodes) contentHeight += node.scrollHeight || node.offsetHeight || 0
      const lineHeight = lineHeightOf(row)
      for (const node of hidden) node.setAttribute(HIDE_ATTR, '')
      const measureResult = { signature, contentHeight, lineHeight }
      state.measures.set(key, measureResult)
      return measureResult
    }

    /**
     * Apply (or undo) the fold on the pinned row, and keep the strip/toolbar in
     * sync. Idempotent and cached: a streaming tick that changes nothing does no
     * measurement and no writes.
     *
     * The row itself is never given `overflow` or `max-height` — only the
     * question content node is hidden.
     */
    function applyFold(row, key, rerun) {
      const lines = effectiveLines()
      const expanded = state.expanded.has(key)
      const nodes = contentNodesOf(row)
      if (nodes.length === 0) return { folded: false, contentHeight: 0, visibleHeight: 0 }

      const { contentHeight, lineHeight } = measure(row, nodes, key)
      const limit = Math.round(lines * lineHeight + 8)
      const overflows = lines > 0 && contentHeight > limit
      const running = row.querySelector(RUNNING)
      const wouldHideRunning = running !== null && nodes.some((node) => node.contains(running))
      // If a future client version moves the progress element inside the
      // question content, never hide it — fail open, and report "not folded"
      // so the summary strip is not shown next to fully visible content.
      const folded = overflows && !expanded && !wouldHideRunning

      // The content nodes carry the fold marker; the row never does.
      // Expanded shows the *text* in full but keeps attachments summarised —
      // a 1600×900 screenshot must never re-take the viewport just because the
      // question was expanded.
      for (const node of nodes) {
        const keepHidden = folded || (expanded && node.matches(ATTACH))
        if (keepHidden) node.setAttribute(HIDE_ATTR, '')
        else node.removeAttribute(HIDE_ATTR)
      }

      // Un-folded content is capped and scrolls inside the pinned block, so
      // "展开"/"不折叠" can never push the answer or the progress row away.
      const cap = Math.round(Math.min(EXPANDED_MAX_PX, (window.innerHeight || 800) * EXPANDED_MAX_VH))
      const capped = !folded && contentHeight > cap
      row.style.setProperty('--dsq-cap', `${cap}px`)
      if (capped) row.setAttribute(CAPPED_ATTR, '')
      else row.removeAttribute(CAPPED_ATTR)
      if (overflows && !expanded && wouldHideRunning) {
        reporter.event('fold-skipped-running-inside-content', { key })
      }

      const summary = ensureSummary(row, key, rerun)
      summary.style.setProperty('--dsq-lines', String(folded ? Math.max(1, lines) : Math.max(1, lines)))
      row.style.setProperty('--dsq-lines', String(Math.max(1, lines)))

      if (folded) {
        fillSummary(summary, row)
        summary.hidden = false
      } else {
        summary.hidden = true
        summary.textContent = ''
      }

      const bar = ensureBar(row, key, rerun)
      const toggle = bar.querySelector('[data-dsq-toggle]')
      if (toggle instanceof HTMLElement) {
        toggle.textContent = expanded ? '收起' : '展开'
        toggle.setAttribute('aria-expanded', String(expanded))
        // No overflow: there is nothing to fold away, so the toggle is noise.
        toggle.hidden = !overflows
      }

      bar.hidden = !overflows

      const visibleHeight = folded ? Math.round(Math.max(1, lines) * lineHeight + 20 + 8) : contentHeight
      return { folded, contentHeight, visibleHeight }
    }

    /** Strip every hint of this plugin from a row that is no longer the target. */
    function clearRow(row) {
      if (!(row instanceof HTMLElement)) return
      row.removeAttribute(ATTR)
      row.removeAttribute(CAPPED_ATTR)
      row.style.removeProperty('--dsq-lines')
      row.style.removeProperty('--dsq-cap')
      for (const node of row.querySelectorAll(`[${HIDE_ATTR}]`)) node.removeAttribute(HIDE_ATTR)
      // A pinned ancestor (group wrapper) does not own the summary/bar directly,
      // so remove them anywhere in the subtree.
      for (const node of row.querySelectorAll(`[${SUMMARY_ATTR}],[${BAR_ATTR}]`)) node.remove()
    }

    /* -------------------------------- pinning ---------------------------- */

    let lastPinned = null
    /** Container the caches belong to; a new scroller means a new session view. */
    let lastContainer = null
    /** The scroller the user last scrolled/clicked — the panel that is really active. */
    let lastActiveContainer = null
    /** Stable per-scroller ids, so state can be keyed without trusting DOM order. */
    const containerIds = new WeakMap()
    let nextContainerId = 1
    function containerIdOf(element) {
      let id = containerIds.get(element)
      if (id === undefined) {
        id = `c${nextContainerId}`
        nextContainerId += 1
        containerIds.set(element, id)
      }
      return id
    }

    function isRendered(node) {
      const rect = node.getBoundingClientRect()
      return rect.height > 0 && rect.width > 0
    }

    /** Capture-phase scroll/pointerdown: remember which panel the user is in. */
    function markActiveFrom(target) {
      if (!(target instanceof Element)) return
      const row = target.closest(ROW)
      if (row !== null) lastActiveContainer = scrollerOf(row)
    }
    /** Set by the module so applyFold can log without threading the reporter. */
    let reporter = { event() {} }

    function repin(rerun) {
      const allRows = Array.from(document.querySelectorAll(ROW))
      if (allRows.length === 0) {
        for (const stale of document.querySelectorAll(`[${ATTR}]`)) clearRow(stale)
        lastPinned = null
        state.decision = null
        reporter.report({ state: 'no-row', folded: false, lines: state.lines, expanded: false })
        return
      }

      // Several chat panels can coexist (one per open session). "Last in DOM
      // order" can belong to a hidden panel, so the panel the user last
      // scrolled/clicked wins; only when that is unknown or gone do we fall
      // back to the last *rendered* row.
      let container = null
      if (lastActiveContainer !== null && lastActiveContainer.isConnected) {
        const activeRows = Array.from(lastActiveContainer.querySelectorAll(ROW))
        if (activeRows.some(isRendered)) container = lastActiveContainer
      }
      if (container === null) {
        const rendered = allRows.filter(isRendered)
        const anchor = rendered.length > 0 ? rendered[rendered.length - 1] : allRows[allRows.length - 1]
        container = scrollerOf(anchor)
      }
      if (container === null) {
        reporter.report({ state: 'no-scroller', folded: false, lines: state.lines, expanded: false })
        return
      }

      // A different scroller means a different session view: per-session state
      // (expansion, measurements) must not leak across it.
      if (lastContainer !== null && lastContainer !== container) {
        state.expanded.clear()
        state.measures.clear()
        state.decision = null
        state.force = true
      }
      lastContainer = container

      const rows = Array.from(container.querySelectorAll(ROW))

      // The question of the *current* turn is the last row that still carries a
      // user bubble; earlier turns keep their own rows and are never covered.
      let target = null
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (hasBubble(rows[i])) {
          target = rows[i]
          break
        }
      }
      if (target === null) {
        for (const stale of document.querySelectorAll(`[${ATTR}]`)) clearRow(stale)
        lastPinned = null
        state.decision = null
        reporter.report({ state: `no-bubble:${rows.length}`, folded: false, lines: state.lines, expanded: false })
        return
      }

      // Pin the question row itself. Sticky resolves against the nearest
      // scrolling ancestor and is only *bounded* by its containing block, so a
      // row inside the flow column sticks for as long as the column scrolls —
      // walking up to the scroller's direct child would select the whole
      // `data-chat-flow` column (0.4.0's bug).
      const pinned = target
      const stickyParent = pinned.parentElement
      // Session identity is part of the key: two sessions can reuse the same
      // flow-key in the same scroller, and an old "展开" must not leak in.
      const flowKey = target.getAttribute('data-chat-flow-key') ?? ''
      const key = `${containerIdOf(container)}#${flowKey}`
      const index = rows.indexOf(pinned)

      // Drop marks (and the fold!) from a row that used to be pinned.
      for (const stale of document.querySelectorAll(`[${ATTR}]`)) {
        if (stale !== pinned) clearRow(stale)
      }
      if (lastPinned !== null && lastPinned !== pinned) {
        clearRow(lastPinned)
        state.decision = null
        state.force = true
      }
      if (lastPinned !== pinned) state.force = true
      lastPinned = pinned

      // Forget expansion state for rows that no longer exist (session switch).
      const sessionPrefix = `${containerIdOf(container)}#`
      const live = new Set(rows.map((row) => sessionPrefix + (row.getAttribute('data-chat-flow-key') ?? '')))
      for (const expandedKey of [...state.expanded]) {
        if (!live.has(expandedKey)) state.expanded.delete(expandedKey)
      }
      for (const measuredKey of [...state.measures.keys()]) {
        if (!live.has(measuredKey)) state.measures.delete(measuredKey)
      }

      const blocker = stickyBlocker(pinned, container)
      pinned.setAttribute(ATTR, '')
      const fold = applyFold(target, key, rerun)
      reporter.report(
        {
          state: `pinned:${index}/${rows.length}`,
          folded: fold.folded,
          lines: state.lines,
          expanded: state.expanded.has(key),
        },
        {
          rows: rows.length,
          index,
          contentHeight: fold.contentHeight,
          visibleHeight: fold.visibleHeight,
          scrollTop: Math.round(container.scrollTop ?? 0),
          stickyBlockedBy: blocker === null ? null : (blocker.getAttribute('class') ?? blocker.tagName),
          stickyParent: stickyParent === null ? null : (stickyParent.getAttribute('class') ?? stickyParent.tagName),
        },
      )
    }

    /* -------------------------------- module ----------------------------- */

    let applied = false

    return {
      inject: ['connection'],
      apply(ctx) {
        if (applied) return
        applied = true

        const rpc = ctx?.connection?.rpc
        reporter = makeReporter(rpc)
        reporter.event('client-loaded', {
          hasRpc: rpc !== undefined && rpc !== null,
          rows: document.querySelectorAll(ROW).length,
          lines: state.lines,
        })

        let scheduled = false
        let timer = 0
        let frame = 0
        let disposed = false
        let lastRunAt = 0
        /** ResizeObserver on every folded content node (image loads, fonts). */
        let resizes = null
        const observed = new Set()
        let observer = null
        let onWindowResize = null
        let onDomReady = null
        let onContentLoad = null
        let onActivity = null

        /**
         * Observe the nodes that are actually folded — the bubble, the
         * attachment block and the reference block — not just the bubble. A
         * screenshot that decodes late resizes the attachment node, and an
         * unwatched node would keep the stale (small) measurement.
         */
        const syncResizeTarget = () => {
          if (resizes === null) return
          const next = new Set(lastPinned === null ? [] : contentNodesOf(lastPinned))
          for (const node of [...observed]) {
            if (!next.has(node)) {
              try {
                resizes.unobserve(node)
              } catch {}
              observed.delete(node)
            }
          }
          for (const node of next) {
            if (observed.has(node)) continue
            try {
              resizes.observe(node)
              observed.add(node)
            } catch {}
          }
        }

        const run = () => {
          frame = 0
          if (disposed) return
          lastRunAt = Date.now()
          try {
            repin(requestRun)
            syncResizeTarget()
          } catch (error) {
            reporter.event('repin-failed', { error: String(error?.message ?? error) })
          }
        }

        /** Coalesce bursts of mutations into one run, at most one per interval. */
        function requestRun() {
          if (disposed || scheduled) return
          scheduled = true
          const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastRunAt))
          timer = window.setTimeout(() => {
            scheduled = false
            timer = 0
            if (disposed) return
            frame = requestAnimationFrame(run)
          }, wait)
        }

        /** Full teardown: observers, listeners, timers, rAF and our DOM marks. */
        function teardown() {
          if (disposed) return
          disposed = true
          try {
            observer?.disconnect()
          } catch {}
          try {
            resizes?.disconnect()
          } catch {}
          observed.clear()
          if (onWindowResize !== null) window.removeEventListener('resize', onWindowResize)
          if (onDomReady !== null) document.removeEventListener('DOMContentLoaded', onDomReady)
          if (onContentLoad !== null) {
            for (const root of [document.body, document.documentElement]) {
              try {
                root?.removeEventListener('load', onContentLoad, true)
              } catch {}
            }
          }
          if (onActivity !== null) {
            document.removeEventListener('scroll', onActivity, true)
            document.removeEventListener('pointerdown', onActivity, true)
          }
          if (timer !== 0) window.clearTimeout(timer)
          if (frame !== 0) cancelAnimationFrame(frame)
          timer = 0
          frame = 0
          scheduled = false
          observer = null
          resizes = null
          onWindowResize = null
          onDomReady = null
          onContentLoad = null
          onActivity = null
          for (const stale of document.querySelectorAll(`[${ATTR}]`)) clearRow(stale)
          lastPinned = null
          lastContainer = null
          state.decision = null
          state.measures.clear()
          state.expanded.clear()
          try {
            document.getElementById(STYLE_ID)?.remove()
          } catch {}
          try {
            document.documentElement.removeAttribute(DIAG_ATTR)
          } catch {}
          // Allow a later Cordis apply() on the same module object to work again.
          applied = false
          reporter.event('disposed', { version: VERSION })
        }

        function start(root) {
          if (disposed) return
          try {
            ensureStyle()
          } catch (error) {
            reporter.event('style-failed', { error: String(error?.message ?? error) })
          }
          run()

          // React swaps turn nodes on every stream tick, so re-tag on structure
          // changes — but ignore the plugin's own nodes and anything the row
          // fold does to the content node, which would otherwise schedule a run
          // on every paint.
          const isOurs = (node) => {
            if (!(node instanceof Element)) return false
            if (node.hasAttribute(BAR_ATTR) || node.hasAttribute(SUMMARY_ATTR)) return true
            return node.closest(`[${BAR_ATTR}],[${SUMMARY_ATTR}]`) !== null
          }
          observer = new MutationObserver((records) => {
            for (const record of records) {
              if (record.target instanceof Element && record.target.closest(`[${BAR_ATTR}],[${SUMMARY_ATTR}]`) !== null) {
                continue
              }
              if (record.type === 'attributes') {
                // Only our own markers change by attribute; ignore them.
                if (record.attributeName === HIDE_ATTR || record.attributeName === ATTR) continue
                requestRun()
                break
              }
              const nodes = [...record.addedNodes, ...record.removedNodes]
              if (nodes.length > 0 && nodes.every(isOurs)) continue
              requestRun()
              break
            }
          })
          // `characterData` matters: a streamed question can change text without
          // any child being added or removed.
          observer.observe(root, { childList: true, subtree: true, characterData: true })

          // Image loads and font swaps change the height without a childList
          // mutation; observe the question content nodes instead of the body.
          // Any size change invalidates the cached measurement.
          resizes = new ResizeObserver(() => {
            state.measures.clear()
            state.force = true
            requestRun()
          })
          syncResizeTarget()

          // A decoded image can change layout before ResizeObserver reports;
          // capture-phase load catches it on the way down. Only images inside
          // the pinned row matter, so unrelated loads stay silent.
          onContentLoad = (event) => {
            const target = event.target
            if (lastPinned === null || !(target instanceof Element) || !lastPinned.contains(target)) return
            state.measures.clear()
            state.force = true
            requestRun()
          }
          root.addEventListener('load', onContentLoad, true)

          onWindowResize = () => {
            state.force = true
            requestRun()
          }
          window.addEventListener('resize', onWindowResize)

          // Which panel is active is a user fact, not a DOM-order fact: track
          // the last scroll/click inside a chat row and pin *that* panel.
          onActivity = (event) => {
            try {
              markActiveFrom(event.target)
            } catch {}
          }
          document.addEventListener('scroll', onActivity, { capture: true, passive: true })
          document.addEventListener('pointerdown', onActivity, { capture: true, passive: true })
        }

        // Cordis releases effects on plugin reload/unload; fall back to the
        // dispose event where `effect` is not available.
        if (typeof ctx?.effect === 'function') {
          ctx.effect(() => teardown, 'dsh-sticky-question: dom')
        } else if (typeof ctx?.on === 'function') {
          ctx.on('dispose', teardown)
        }

        const root = document.body ?? document.documentElement
        if (root === null) {
          // `immediately: true` can run before <body> exists.
          onDomReady = () => {
            try {
              start(document.body ?? document.documentElement)
            } catch (error) {
              reporter.event('apply-failed', { error: String(error?.message ?? error) })
            }
          }
          document.addEventListener('DOMContentLoaded', onDomReady, { once: true })
          return
        }
        start(root)
      },
    }
  },
})
