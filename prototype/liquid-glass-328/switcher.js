// PROTOTYPE, throwaway: switches variant, theme and effects in place and keeps them in the address.
(() => {
  const names = { A: "Flat, as today", B: "Wash and frosted", C: "Floating glass" };
  const keys = Object.keys(names);
  const root = document.documentElement;
  const query = new URLSearchParams(location.search);
  const state = {
    variant: keys.includes(query.get("variant")) ? query.get("variant") : "C",
    theme: query.get("theme") === "dark" ? "dark" : "light",
    effects: query.get("effects") === "reduced" ? "reduced" : "full",
    view: query.get("view") === "week" ? "week" : "month",
    editor: query.get("editor") === "1",
  };
  const templates = document.querySelectorAll("template[data-proto-view]"); // only in the one-file build
  const bar = document.createElement("div");
  bar.id = "proto-switcher";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "Prototype switcher");
  bar.innerHTML = '<button data-do="previous" aria-label="Previous variant">←</button><output></output><button data-do="next" aria-label="Next variant">→</button>'
    + '<button data-do="theme"></button><button data-do="effects"></button><button data-do="view"></button><button data-do="hide">Hide (H)</button>';
  const editor = window.protoEditor;
  const onFormPage = location.pathname === "/wall/events/new";
  const setEditor = (open) => { state.editor = open; show(); };
  /** Sends the page to an address of the application with the prototype's choices on it. */
  function go(href, open) {
    const url = new URL(href, location.href);
    for (const name of ["variant", "theme", "effects"]) url.searchParams.set(name, state[name]);
    if (open) url.searchParams.set("editor", "1");
    location.replace(url);
  }
  /** Add event: a page of its own in A, a panel over the calendar in B and C. */
  function showEditor() {
    if (!editor) return;
    if (templates.length) place();
    else if (onFormPage && state.variant !== "A") return go(document.querySelector("form .cancel").href, true);
    if (!editor.available()) return;
    if (!state.editor) editor.close(bar);
    else if (state.variant !== "A") editor.open(bar, () => setEditor(false));
    else if (!templates.length) go(document.querySelector("a.add-event").href, false);
  }
  function show() {
    for (const name of ["variant", "theme", "effects"]) root.dataset[name] = state[name];
    const now = new URLSearchParams(location.search);
    for (const name of ["variant", "theme", "effects"]) now.set(name, state[name]);
    if (templates.length) now.set("view", state.view);
    if (state.editor && !onFormPage) now.set("editor", "1"); else now.delete("editor");
    history.replaceState(history.state, "", "?" + now + location.hash);
    bar.querySelector("output").textContent = `${state.variant} (${names[state.variant]})`;
    bar.querySelector('[data-do="theme"]').textContent = "Theme: " + state.theme;
    bar.querySelector('[data-do="effects"]').textContent = "Effects: " + state.effects;
    bar.querySelector('[data-do="view"]').textContent = "View: " + state.view;
    showEditor();
  }
  let placed;
  function place() {
    const wanted = state.editor && state.variant === "A" ? "new" : state.view;
    if (placed === wanted) return;
    placed = wanted;
    const template = [...templates].find((each) => each.dataset.protoView === wanted);
    if (template) {
      document.body.className = wanted === "new" ? "sheet" : "wall-calendar";
      document.body.replaceChildren(template.content.cloneNode(true));
    }
    document.body.append(bar);
  }
  const step = (by) => { state.variant = keys[(keys.indexOf(state.variant) + by + keys.length) % keys.length]; show(); };
  const actions = {
    previous: () => step(-1), next: () => step(1),
    theme() { state.theme = state.theme === "light" ? "dark" : "light"; show(); },
    effects() { state.effects = state.effects === "full" ? "reduced" : "full"; show(); },
    view() {
      state.view = state.view === "week" ? "month" : "week";
      if (templates.length) { place(); show(); return; }
      const { editor: open, ...rest } = state;
      location.assign("/wall/calendar?" + new URLSearchParams(open && !onFormPage ? { ...rest, editor: "1" } : rest));
    },
    hide() { bar.hidden = !bar.hidden; },
  };
  bar.addEventListener("click", (event) => actions[event.target.closest("button")?.dataset.do]?.());
  addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target.closest?.("input, textarea, select, [contenteditable]")) return;
    const action = { ArrowLeft: "previous", ArrowRight: "next", h: "hide", H: "hide" }[event.key];
    if (action) { event.preventDefault(); actions[action](); }
  });
  addEventListener("click", (event) => {
    if (!editor) return;
    const link = event.target.closest?.("a");
    const inPlace = templates.length > 0;
    if (link?.matches(".add-event") && editor.available() && (inPlace || state.variant !== "A")) { event.preventDefault(); setEditor(true); }
    else if (link?.matches(".cancel") && inPlace && placed === "new") { event.preventDefault(); setEditor(false); }
  }, true);
  if (templates.length) for (const kind of ["click", "submit"]) {
    // The one-file build has no server: its links and forms do nothing.
    document.addEventListener(kind, (event) => { if (kind === "submit" || event.target.closest("a")) event.preventDefault(); });
  }
  place();
  show();
})();
