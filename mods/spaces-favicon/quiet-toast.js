// Notifications are off in this setup: the sidebar's dots and the window header already say which
// agent needs you or finished, so a banner in the corner only said it again. Herdr has no setting
// for that — Settings > Alerts turns the sound off and notes that "a note shows in the corner
// either way" — so the mod that draws them closes each one the moment it is posted. Sounds still
// play; nothing else about notifications changes.
//
// Herdr owns mods/toast: every start files an edited copy as `mods/toast-edited` and puts its own
// version back. This file is the source; the sidebar (spaces-favicon, quietToasts) copies it over
// Herdr's whenever it loads and clears away the -edited copies, which are only ever this file.

import { View, div } from "gpui-kit";
import { props, closeOverlay } from "herdr";

export default class Toast extends View {
  init(_props, cx) {
    const id = props()?.overlay;
    // Not straight from init: the overlay is still being put up, so this waits a turn. Without an
    // id there is nothing to close (a check harness loads the mod with no props).
    if (id) cx.spawn(() => closeOverlay(id));
  }

  render() {
    return div();
  }
}
