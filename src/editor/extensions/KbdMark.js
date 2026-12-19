import { Mark, mergeAttributes } from '@tiptap/core';

export const KbdMark = Mark.create({
  name: 'kbd',
  excludes: '',

  parseHTML() {
    return [{ tag: 'kbd' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['kbd', mergeAttributes(HTMLAttributes), 0];
  }
});
