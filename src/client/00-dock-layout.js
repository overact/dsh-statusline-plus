    var module = { exports: {} }
    var React = require('react')
    var ReactDOM = require('react-dom')
    var Primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    var COMPONENT_ORDER = ['git', 'context', 'tps', 'cost', 'activity', 'tools']
    var COMPONENTS = {
      git: { field: 'showGit', label: 'layoutGit', fallback: true },
      context: { field: 'showContext', label: 'layoutContext', fallback: true },
      tps: { field: 'showTps', label: 'layoutTps', fallback: true },
      cost: { field: 'showCost', label: 'layoutCost', fallback: true },
      activity: { field: 'showActivity', label: 'layoutActivityLabel', fallback: true },
      tools: { field: 'showTools', label: 'layoutTools', fallback: false },
    }
    // Other plugins add bottom-row components by registering into DOCK_ITEM_SLOT
    // under a namespaced id ("plugin.item"); registering a built-in id replaces
    // that built-in. lib/config.js validates the same ids on the Host.
    var DOCK_ITEM_SLOT = 'statusline-plus.dock.item'
    var EXTENSION_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}\.[a-z0-9][a-z0-9._-]{0,31}$/i
    function isExtensionId(id) { return typeof id === 'string' && EXTENSION_ID_RE.test(id) }
    // A saved order keeps an extension's id while it is not loaded, so its
    // place survives a restart; built-ins missing from it are appended.
    function componentOrder(value) {
      var picked = Array.isArray(value) ? value.slice(0, 48).filter(function (id, i, all) { return (COMPONENT_ORDER.indexOf(id) !== -1 || isExtensionId(id)) && all.indexOf(id) === i }) : []
      return picked.concat(COMPONENT_ORDER.filter(function (id) { return picked.indexOf(id) === -1 }))
    }
    // The order to show: the saved one plus loaded extensions it has not seen yet,
    // at the end. When that would pass the 48-id cap, ids of extensions that are
    // not loaded give way, last saved first, so every shown item stays movable.
    function layoutOrder(value, extensions) {
      var order = componentOrder(value), loaded = (extensions || []).map(function (item) { return item.id })
      var fresh = loaded.filter(function (id) { return order.indexOf(id) === -1 })
      for (var i = order.length - 1; i >= 0 && order.length + fresh.length > 48; i--) {
        if (COMPONENT_ORDER.indexOf(order[i]) === -1 && loaded.indexOf(order[i]) === -1) order.splice(i, 1)
      }
      return order.concat(fresh)
    }
    function reorderComponent(value, source, target, after) {
      var order = componentOrder(value)
      if (source === target || order.indexOf(source) === -1 || order.indexOf(target) === -1) return order
      order.splice(order.indexOf(source), 1)
      order.splice(order.indexOf(target) + (after ? 1 : 0), 0, source)
      return order
    }
    function clearOrderDrag(list) {
      var drag = list && list.slpOrderDrag
      if (!drag) return
      delete list.slpOrderDrag
      Array.from(list.children).forEach(function (row) { row.removeAttribute('data-dragging'); row.removeAttribute('data-drop') })
      if (drag.handle.hasPointerCapture && drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId)
    }
    function startOrderDrag(event, id) {
      var handle = event.currentTarget, list = handle.closest('.slp-order-list')
      if (!list || event.button !== 0 || event.isPrimary === false || handle.matches(':disabled')) return
      clearOrderDrag(list)
      event.preventDefault()
      handle.focus()
      list.slpOrderDrag = { source: id, pointerId: event.pointerId, handle: handle, startY: event.clientY, active: false, target: null }
      if (handle.setPointerCapture) handle.setPointerCapture(event.pointerId)
    }
    function moveOrderDrag(event) {
      var list = event.currentTarget, drag = list.slpOrderDrag
      if (!drag || drag.pointerId !== event.pointerId) return
      if (!drag.active && Math.abs(event.clientY - drag.startY) < 4) return
      drag.active = true
      event.preventDefault()
      var box = list.getBoundingClientRect(), rows = Array.from(list.children)
      rows.forEach(function (row) {
        row.removeAttribute('data-drop')
        row.setAttribute('data-dragging', row.getAttribute('data-component') === drag.source ? 'true' : 'false')
      })
      drag.target = null
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top - 8 || event.clientY > box.bottom + 8) return
      var row = rows.find(function (item) { return event.clientY <= item.getBoundingClientRect().bottom }) || rows[rows.length - 1]
      if (!row) return
      var bounds = row.getBoundingClientRect()
      drag.target = row.getAttribute('data-component')
      drag.after = event.clientY >= bounds.top + bounds.height / 2
      row.setAttribute('data-drop', drag.after ? 'after' : 'before')
    }
    function finishOrderDrag(event, config, onChange, shown) {
      var list = event.currentTarget, drag = list.slpOrderDrag
      if (!drag || drag.pointerId !== event.pointerId) return
      moveOrderDrag(event)
      var base = shown || config.componentOrder
      var next = drag.active && drag.target ? reorderComponent(base, drag.source, drag.target, drag.after) : null
      clearOrderDrag(list)
      if (next && JSON.stringify(next) !== JSON.stringify(componentOrder(base))) onChange({ componentOrder: next })
    }
    // Drag a component inside the live bottom row. A press that moves less than
    // DOCK_DRAG_PX stays a click, so chips keep opening their panels; a drag
    // swallows the click that ends it, and Escape cancels.
    // While dragging, the row previews the result: the picked item, faint and
    // outlined, takes its new place and the others slide aside (CSS `order`
    // plus a short FLIP animation). A translucent copy, a size smaller and as
    // wide as its content, stays under the pointer at the point it was grabbed,
    // so nothing jumps when the drag starts, and keeps within the row's height. The preview's `order` stays until React
    // renders the saved order underneath.
    var DOCK_DRAG_PX = 6, DOCK_SHIFT_MS = 160, DOCK_GHOST_SCALE = 0.88
    var DOCK_GHOST_TEXT = ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'fontVariantNumeric', 'letterSpacing', 'color']
    function dockItems(row) {
      return Array.from(row.children).filter(function (item) { return item.hasAttribute('data-component') && item.getClientRects().length > 0 })
    }
    // Layout boxes ignore running transforms: hit testing against an item in
    // mid-slide would flip the target back and forth.
    function dockLayoutBox(item) {
      var parent = item.offsetParent, base = parent ? parent.getBoundingClientRect() : { left: 0, top: 0 }
      var left = base.left + (parent ? parent.clientLeft : 0) + item.offsetLeft, top = base.top + (parent ? parent.clientTop : 0) + item.offsetTop
      return { left: left, top: top, right: left + item.offsetWidth, bottom: top + item.offsetHeight, width: item.offsetWidth }
    }
    // The row wraps: the target is the nearest other item on the pointer's
    // line, and the picked item goes before or after its centre.
    function dockDropOrder(row, order, source, x, y) {
      var best = null
      dockItems(row).forEach(function (item) {
        var id = item.getAttribute('data-component')
        if (id === source) return
        var box = dockLayoutBox(item)
        var dy = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0
        var dx = x < box.left ? box.left - x : x > box.right ? x - box.right : 0
        if (!best || dy < best.dy || (dy === best.dy && dx < best.dx)) best = { id: id, dy: dy, dx: dx, after: x > box.left + box.width / 2 }
      })
      return best ? reorderComponent(order, source, best.id, best.after) : componentOrder(order)
    }
    function reducedMotion() {
      return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    }
    // Show `order` (null: the DOM order) and slide every moved item from where
    // it is drawn now, including mid-animation, to its new place.
    function previewDockOrder(row, order) {
      var items = dockItems(row), from = items.map(function (item) { return item.getBoundingClientRect() })
      items.forEach(function (item) { if (item.slpShift) { item.slpShift.cancel(); item.slpShift = null } })
      items.forEach(function (item) { item.style.order = order ? String(order.indexOf(item.getAttribute('data-component'))) : '' })
      if (reducedMotion()) return
      items.forEach(function (item, index) {
        var to = item.getBoundingClientRect(), dx = from[index].left - to.left, dy = from[index].top - to.top
        if ((dx || dy) && typeof item.animate === 'function') {
          item.slpShift = item.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: DOCK_SHIFT_MS, easing: 'cubic-bezier(.2,.8,.2,1)' })
        }
      })
    }
    function useDockDrag(row, order, onReorder) {
      var latest = React.useRef(null)
      latest.current = { order: order, onReorder: onReorder }
      var orderKey = JSON.stringify(order)
      // React has rendered the saved order: drop the preview's `order` styles.
      React.useLayoutEffect(function () {
        if (row && !row.hasAttribute('data-reordering')) dockItems(row).forEach(function (item) { item.style.order = '' })
      }, [row, orderKey])
      React.useEffect(function () {
        if (!row) return undefined
        var drag = null
        function lift(item) {
          var box = item.getBoundingClientRect(), style = getComputedStyle(item), ghost = item.cloneNode(true)
          ;['data-component', 'data-dragging', 'data-line-start', 'style'].forEach(function (name) { ghost.removeAttribute(name) })
          ghost.className = 'slp-dock-item slp-dock-ghost'
          ghost.setAttribute('aria-hidden', 'true')
          // Outside the row the copy loses every rule scoped to it (sizes,
          // tabular figures, colours), so each element takes its original's
          // text styles. A component is a handful of nodes.
          var originals = [item].concat(Array.from(item.querySelectorAll('*'))), copies = [ghost].concat(Array.from(ghost.querySelectorAll('*')))
          originals.forEach(function (node, index) {
            var computed = index ? getComputedStyle(node) : style, copy = copies[index]
            // Longhands: the computed `font` shorthand is empty once tabular figures are set.
            if (copy) DOCK_GHOST_TEXT.forEach(function (name) { copy.style[name] = computed[name] })
          })
          // Scaled down around the grabbed point, so that point stays under the pointer.
          ghost.style.transformOrigin = (drag.x - box.left) + 'px ' + (drag.y - box.top) + 'px'
          document.body.appendChild(ghost)
          return { node: ghost, dx: drag.x - box.left, dy: drag.y - box.top, height: box.height }
        }
        // The grabbed point stays under the pointer; vertically the copy keeps
        // within the row, so a wavering hand does not bob it up and down.
        function follow(ghost, event) {
          var rowBox = row.getBoundingClientRect()
          var top = Math.max(rowBox.top, Math.min(event.clientY - ghost.dy, rowBox.bottom - ghost.height))
          ghost.node.style.transform = 'translate(' + (event.clientX - ghost.dx) + 'px,' + top + 'px) scale(' + DOCK_GHOST_SCALE + ')'
        }
        function finish(commit) {
          if (!drag) return
          var done = drag
          drag = null
          document.removeEventListener('keydown', key, true)
          window.removeEventListener('pointerup', up)
          window.removeEventListener('pointercancel', cancel)
          if (done.ghost && done.ghost.node.parentNode) done.ghost.node.parentNode.removeChild(done.ghost.node)
          row.removeAttribute('data-reordering')
          if (done.item) done.item.removeAttribute('data-dragging')
          if (row.hasPointerCapture && row.hasPointerCapture(done.pointerId)) row.releasePointerCapture(done.pointerId)
          if (!done.active) return
          var current = latest.current, before = JSON.stringify(componentOrder(current.order))
          if (commit && done.preview && JSON.stringify(done.preview) !== before) current.onReorder(done.preview)
          else previewDockOrder(row, null)
        }
        function down(event) {
          var item = event.target && event.target.closest && event.target.closest('.slp-dock-item')
          if (!item || item.parentElement !== row || event.button !== 0 || event.isPrimary === false) return
          finish(false)
          drag = { id: item.getAttribute('data-component'), item: item, pointerId: event.pointerId, x: event.clientX, y: event.clientY, active: false, preview: null, ghost: null }
          window.addEventListener('pointerup', up)
          window.addEventListener('pointercancel', cancel)
        }
        function move(event) {
          if (!drag || drag.pointerId !== event.pointerId) return
          if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) { finish(false); return }
          if (!drag.active) {
            if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DOCK_DRAG_PX) return
            drag.active = true
            if (row.setPointerCapture) { try { row.setPointerCapture(event.pointerId) } catch (_) {} }
            row.setAttribute('data-reordering', 'true')
            drag.item.setAttribute('data-dragging', 'true')
            var selection = window.getSelection && window.getSelection()
            if (selection && selection.removeAllRanges) selection.removeAllRanges()
            drag.ghost = lift(drag.item)
            // Escape is watched only while a drag is live, not on every keystroke.
            document.addEventListener('keydown', key, true)
          }
          event.preventDefault()
          if (drag.ghost) follow(drag.ghost, event)
          var next = dockDropOrder(row, latest.current.order, drag.id, event.clientX, event.clientY)
          if (JSON.stringify(next) === JSON.stringify(drag.preview || componentOrder(latest.current.order))) return
          drag.preview = next
          previewDockOrder(row, next)
        }
        function up(event) {
          if (!drag || drag.pointerId !== event.pointerId) return
          if (drag.active) {
            // The click that ends a drag must not open the chip under the pointer.
            var swallow = function (click) { click.stopPropagation(); click.preventDefault() }
            window.addEventListener('click', swallow, true)
            setTimeout(function () { window.removeEventListener('click', swallow, true) }, 0)
          }
          finish(true)
        }
        function cancel() { finish(false) }
        function key(event) { if (event.key === 'Escape' && drag && drag.active) { event.stopPropagation(); finish(false) } }
        function lost(event) { if (drag && drag.active && drag.pointerId === event.pointerId) finish(false) }
        row.addEventListener('pointerdown', down)
        row.addEventListener('pointermove', move)
        row.addEventListener('pointerup', up)
        row.addEventListener('pointercancel', cancel)
        row.addEventListener('lostpointercapture', lost)
        return function () {
          finish(false)
          row.removeEventListener('pointerdown', down)
          row.removeEventListener('pointermove', move)
          row.removeEventListener('pointerup', up)
          row.removeEventListener('pointercancel', cancel)
          row.removeEventListener('lostpointercapture', lost)
        }
      }, [row])
    }
    function componentEnabled(config, id) {
      var spec = COMPONENTS[id]
      if (!spec) return !(Array.isArray(config.hiddenComponents) && config.hiddenComponents.indexOf(id) !== -1)
      var value = config[spec.field]
      return value === undefined ? spec.fallback : !!value
    }
    function layoutPreset(id) {
      var patch = { showGit: true, showContext: true, showCost: true, showTps: true, showActivity: true, showTools: true, componentOrder: COMPONENT_ORDER.slice() }
      if (id === 'native') Object.assign(patch, { showContext: false, showTools: false })
      else if (id === 'minimal') Object.assign(patch, { showTps: false, showActivity: false, showTools: false })
      else if (id === 'activity') patch.componentOrder = ['tools', 'activity', 'git', 'context', 'tps', 'cost']
      else if (id !== 'balanced') return null
      return patch
    }
    function matchingPreset(config) {
      return ['balanced', 'native', 'minimal', 'activity'].find(function (id) {
        var patch = layoutPreset(id)
        // Presets arrange built-ins; extensions placed between them do not make a layout custom.
        var builtIns = function (order) { return componentOrder(order).filter(function (id) { return COMPONENTS[id] }) }
        return Object.keys(patch).every(function (key) { return key === 'componentOrder' ? JSON.stringify(builtIns(config[key])) === JSON.stringify(patch[key]) : !!config[key] === patch[key] })
      }) || 'custom'
    }

