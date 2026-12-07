/** Keep native nested dialogs open until their explicit Close action. */
export function attachCloseButtonOnlyDialog(node: HTMLDialogElement) {
  node.setAttribute("closedby", "none");
  const keepOpen = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
  const keepEscape = (event: KeyboardEvent) => { if (event.key === "Escape") keepOpen(event); };
  node.addEventListener("cancel", keepOpen);
  node.addEventListener("keydown", keepEscape);
  return () => { node.removeEventListener("cancel", keepOpen); node.removeEventListener("keydown", keepEscape); };
}
