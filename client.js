/**
 * Client half of dsh-sticky-question.
 *
 * What the chat DOM actually looks like (DeepSeek Harness 2.x client):
 *
 *   <scroller>
 *     └── <div data-chat-flow-key="…" data-chat-turn="…">      one row per turn
 *           └── … <div data-message-bubble>…</div>             the user's bubble
 *
 * There is **no** `data-chat-flow` attribute; an earlier version of this plugin
 * looked for it and therefore pinned nothing at all. Rows may also sit inside a
 * group row (`data-chat-group-key`), and `position: sticky` only works on a
 * direct child of the scroll container — so we walk up to that child.
 *
 * The pin survives re-renders because every pin decision is re-computed from
 * the DOM (last row that carries a bubble) rather than stored per node, and it
 * is re-applied through a MutationObserver plus a rAF debounce.
 */
window.__ModuleLoader__.load({
  id: 'dsh-sticky-question',
  factory() {
    const VERSION = '0.2.0'
    const CHANNEL = '/sticky-question'
    const STYLE_ID = 'dsh-sticky-question-style'
    const ATTR = 'data-dsh-pinned-q'
    const ROW = '[data-chat-flow-key]'
    const BUBBLE = '[data-message-bubble]'
    /** Diagnostic attribute: `<html data-dsh-sticky-question="pinned:12/34">`. */
    const DIAG_ATTR = 'data-dsh-sticky-question'
    /** Do not flood the log: at most one report per interval unless the state changes. */
    const REPORT_INTERVAL_MS = 1500

    const CSS = `
[${ATTR}] {
  position: sticky !important;
  top: 0 !important;
  z-index: 8;
  isolation: isolate;
  background: var(--dsw-alias-bg-page, light-dark(#ffffff, #171717));
  border-radius: 0 0 12px 12px;
  box-shadow: 0 10px 14px -12px rgba(0, 0, 0, 0.55);
}
`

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
        report(state, extra = {}) {
          document.documentElement.setAttribute(DIAG_ATTR, state)
          const now = Date.now()
          if (state === last && now - lastAt < REPORT_INTERVAL_MS) return
          last = state
          lastAt = now
          call('log', { event: 'repin', version: VERSION, state, ...extra })
        },
        event(event, extra = {}) {
          call('log', { event, version: VERSION, ...extra })
        },
      }
    }

    function repin(reporter) {
      // A session switch replaces the whole flow: drop stale marks first.
      for (const stale of document.querySelectorAll(`[${ATTR}]`)) {
        if (stale instanceof HTMLElement) stale.removeAttribute(ATTR)
      }

      const anyRow = document.querySelector(ROW)
      const container = anyRow?.parentElement ?? null
      if (anyRow === null || container === null) {
        reporter.report('no-row')
        return
      }

      const rows = Array.from(container.children).filter(
        (node) => node instanceof HTMLElement && node.matches(ROW),
      )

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
        reporter.report(`no-bubble:${rows.length}`)
        return
      }

      let pinned = target
      while (pinned.parentElement !== null && pinned.parentElement !== container) {
        pinned = pinned.parentElement
      }
      if (pinned.parentElement !== container) {
        reporter.report(`unpinnable:${rows.length}`)
        return
      }

      pinned.setAttribute(ATTR, '')
      reporter.report(`pinned:${rows.indexOf(pinned)}/${rows.length}`, {
        rows: rows.length,
        index: rows.indexOf(pinned),
        scrollTop: Math.round(container.scrollTop ?? 0),
      })
    }

    return {
      inject: ['connection'],
      apply(ctx) {
        const rpc = ctx?.connection?.rpc
        const reporter = makeReporter(rpc)
        reporter.event('client-loaded', {
          hasRpc: rpc !== undefined && rpc !== null,
          rows: document.querySelectorAll(ROW).length,
        })

        try {
          ensureStyle()
          repin(reporter)
        } catch (error) {
          reporter.event('apply-failed', { error: String(error?.message ?? error) })
        }

        let scheduled = false
        const schedule = () => {
          if (scheduled) return
          scheduled = true
          requestAnimationFrame(() => {
            scheduled = false
            try {
              repin(reporter)
            } catch (error) {
              reporter.event('repin-failed', { error: String(error?.message ?? error) })
            }
          })
        }

        // React swaps turn nodes on every stream tick, so re-tag on any mutation.
        new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true })
        window.addEventListener('resize', schedule)
      },
    }
  },
})
