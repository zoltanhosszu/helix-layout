// Empty room in a layout, where a block is wanted only for its size and the background the layout
// gives it: a layout's padding is one value for top and bottom alike, so a margin on one side alone
// is a block of this.

import { View, div } from "gpui-kit";

export default class Spacer extends View {
  render() {
    return div().size_full();
  }
}
