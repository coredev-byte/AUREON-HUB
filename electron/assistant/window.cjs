"use strict"
// Janela da Aureon Intelligence: cobre o monitor onde está o mouse (o brilho nas bordas) e mostra a caixinha de conversa
// num canto. O mouse atravessa tudo, menos a caixinha (a página avisa quando o ponteiro entra nela).
// Abre por um atalho próprio (não mexe em nenhum atalho do Windows). Fecha com Esc, no X ou clicando fora.
const { BrowserWindow, screen } = require("electron")
const windows = require("../core/windows.cjs")

function createAssistantWindow() {
  let win = null
  let ready = false
  let pending = null
  let openedAt = 0

  function make() {
    win = new BrowserWindow({
      show: false, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, hasShadow: false, focusable: true, backgroundColor: "#00000000",
      title: "aureon-assistant", webPreferences: windows.webPreferences({ backgroundThrottling: false }),
    })
    win.setAlwaysOnTop(true, "screen-saver")
    win.setIgnoreMouseEvents(true, { forward: true })
    windows.register(win, "assistant")
    windows.load(win, "assistant")
    win.webContents.once("did-finish-load", () => { ready = true; if (pending) { send(pending); pending = null } })
    // clicou em outro lugar: a conversa sai de cena
    // (no primeiro instante depois de abrir, outro programa pode roubar o foco: isso não fecha a conversa)
    win.on("blur", () => { if (win && !win.isDestroyed() && win.isVisible() && Date.now() - openedAt > 800) win.webContents.send("assistant:close") })
    win.on("closed", () => { win = null; ready = false })
  }

  function send(msg) { win?.webContents.send("assistant:open", msg) }

  function open(opts = {}) {
    if (!win || win.isDestroyed()) make()
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    openedAt = Date.now()
    win.setBounds(d.bounds)
    win.showInactive()
    win.focus()
    win.moveTop()
    const msg = { listen: !!opts.listen, text: typeof opts.text === "string" ? opts.text.slice(0, 2000) : "" }
    if (ready) send(msg); else pending = msg
  }

  function hide() {
    if (!win || win.isDestroyed()) return
    win.setIgnoreMouseEvents(true, { forward: true })
    win.hide()
  }

  function toggle(opts) {
    if (win && !win.isDestroyed() && win.isVisible()) win.webContents.send("assistant:close")
    else open(opts)
  }

  /** a página avisa quando o ponteiro está sobre a caixinha (aí ela pega o mouse) */
  function interactive(on) { if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(!on, { forward: true }) }

  return { open, hide, toggle, interactive, isOpen: () => !!win && !win.isDestroyed() && win.isVisible() }
}

module.exports = { createAssistantWindow }
