import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';

const textAlignAttribute = {
  textAlign: {
    default: null,
    parseHTML: (element) => element.style.textAlign || element.getAttribute('align') || null,
    renderHTML: (attributes) => {
      if (!attributes.textAlign) return {};
      return { style: `text-align: ${attributes.textAlign}` };
    }
  }
};

export const AlignedTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...textAlignAttribute
    };
  }
});

export const AlignedTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...textAlignAttribute
    };
  }
});
