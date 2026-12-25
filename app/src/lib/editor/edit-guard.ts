import { Plugin } from '@tiptap/pm/state';

/** a view-only page refuses every change, also from a command no button offers */
export const editGuard = (can: () => boolean) =>
	new Plugin({ filterTransaction: (tr) => !tr.docChanged || can() });
