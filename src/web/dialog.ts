export async function dismissDialog(dialog: HTMLDialogElement, after: () => void) {
  if (dialog.hasAttribute("data-closing")) return;
  dialog.setAttribute("data-closing", "");
  await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished));
  dialog.close();
  after();
}
